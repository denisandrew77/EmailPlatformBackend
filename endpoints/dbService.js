import { Router } from "express";
import jwt from "jsonwebtoken";
import { supabase } from "../SupabaseClient/supabaseClient.js";
import { enqueueEmailJob, enqueueEmailJobs } from "../services/emailQueueService.js";
import { sendEmail } from "../services/emailSenderService.js";
import { hashPassword, isPasswordHash, verifyPassword } from "../services/passwordService.js";
import { quotationScheduleError } from "../services/quotationSchedule.js";
import { getEmailAllowance, validateAllowance } from "../services/emailAllowanceService.js";
import { createQuotationOfferLinks } from "../offers/links.js";
import { companyDetailValues } from "../services/companyDetails.js";
import { createInternalOffersRouter } from "./offers.js";
import {
    buildUncategorizedCompanyEmailJobs,
    normalizeUncategorizedCompanyMessage,
} from "../services/uncategorizedCompanyEmail.js";

export const dbRouter = Router();

const getAccessToken = (req) => {
    const authorization = req.headers.authorization;
    if (!authorization) return null;

    const [scheme, credentials] = authorization.trim().split(/\s+/);
    if (scheme?.toLowerCase() === "bearer") return credentials || null;

    // Keep accepting existing clients that send the raw JWT during migration.
    return authorization.trim();
};

const getAuthorizedUser = async (req) => {
    const token = getAccessToken(req);
    if (!token || !process.env.ACCESS_TOKEN_SECRET) return null;

    try {
        const payload = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
        if (!payload?.id) return null;
        if (payload.userType === "external") return null;

        const { data: user, error } = await supabase
            .from("Users")
            .select("id, userName, adminRole")
            .eq("id", payload.id)
            .maybeSingle();

        if (error || !user) return null;

        return { token, payload, user };
    } catch {
        return null;
    }
};

const getAuthorizedExternalUser = async (req) => {
    const token = getAccessToken(req);
    if (!token || !process.env.ACCESS_TOKEN_SECRET) return null;

    try {
        const payload = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
        const hasExternalPayloadShape = payload?.userType === "external" || payload?.companyName || payload?.emailAddress;

        if (!payload?.id || !hasExternalPayloadShape) return null;

        let query = supabase
            .from("Companies")
            .select('id, emailAddress, name, phoneNumber')
            .eq("id", payload.id);

        if (payload.emailAddress) {
            query = query.ilike("emailAddress", payload.emailAddress);
        }

        if (payload.companyName) {
            query = query.ilike("name", payload.companyName);
        }

        const { data: company, error } = await query.maybeSingle();

        if (error || !company) return null;

        return {
            token,
            payload,
            user: {
                ...company,
                companyName: company.name,
            },
        };
    } catch {
        return null;
    }
};

const requireAuthenticatedUser = async (req, res, next) => {
    const user = await getAuthorizedUser(req);

    if (!user) {
        return res.status(401).json({ error: "Missing, invalid, or expired user token" });
    }

    req.user = user;
    next();
};

const requireAuthenticatedExternalUser = async (req, res, next) => {
    const user = await getAuthorizedExternalUser(req);

    if (!user) {
        const internalUser = await getAuthorizedUser(req);
        if (internalUser) {
            return res.status(403).json({ error: "External company user access required" });
        }

        return res.status(401).json({ error: "Missing, invalid, or expired external user token" });
    }

    req.externalUser = user;
    next();
};

const requireAuthenticatedInternalOrExternalUser = async (req, res, next) => {
    const internalUser = await getAuthorizedUser(req);

    if (internalUser) {
        req.user = internalUser;
        return next();
    }

    const externalUser = await getAuthorizedExternalUser(req);

    if (externalUser) {
        req.externalUser = externalUser;
        return next();
    }

    return res.status(401).json({ error: "Missing, invalid, or expired user token" });
};

const requireValidJwtToken = (req, res, next) => {
    const token = getAccessToken(req);

    if (!token || !process.env.ACCESS_TOKEN_SECRET) {
        return res.status(401).json({ error: "Missing, invalid, or expired user token" });
    }

    try {
        req.authPayload = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
        return next();
    } catch {
        return res.status(401).json({ error: "Missing, invalid, or expired user token" });
    }
};

const requireInternalUser = (req, res, next) => {
    if (!req.user) {
        return res.status(403).json({ error: "Internal application access required" });
    }

    next();
};

export const requireAdmin = async (req, res) => {
    const user = await getAuthorizedUser(req);

    if (!user) {
        res.status(401).json({ error: "Missing or invalid user token" });
        return false;
    }

    if (!normalizeAdminRole(user.user.adminRole)) {
        res.status(403).json({ error: "Admin rights required" });
        return false;
    }

    req.user = user;
    return true;
};

dbRouter.use(createInternalOffersRouter({
    database: supabase,
    requireInternalUser: requireAuthenticatedUser,
    requireAdmin,
}));

const quotationCategoriesToTypeList = (quotation) => {
    const categories = [];

    if (quotation.threeTonnCategory || quotation.caddyCategory) {
        categories.push("Caddy / 3.5T Box");
    }

    if (quotation.internalTestCategory) categories.push("Internal / Test");

    if (quotation.sevenTonnCategory) {
        categories.push("7.5T Truck - 24T Truck");
    }

    return categories;
};

const toQuotationResponse = (quotation, goods, users = []) => ({
    id: quotation.id,
    offersStatus: quotation.offersStatus,
    offersCloseAt: quotation.offersCloseAt,
    dateSent: quotation.createdAt ? new Date(quotation.createdAt).toLocaleDateString("ro-RO") : "",
    sender: {
        postalCode: quotation.senderPostalCode,
        city: quotation.senderCity,
        country: quotation.senderCountry,
        date: quotation.senderDate,
        time: quotation.senderTime,
    },
    receiver: {
        postalCode: quotation.receiverPostalCode,
        city: quotation.receiverCity,
        country: quotation.receiverCountry,
        date: quotation.receiverDate,
        time: quotation.receiverTime,
    },
    goods: goods
        .filter((good) => good.quotationNumber === quotation.id)
        .map((good) => ({
            type: good.goodsType,
            number: good.goodsNumber,
            length: good.goodsLength,
            width: good.goodsWidth,
            height: good.goodsHeight,
            weight: good.goodsWeight,
            stack: good.goodsStack,
        })),
    observations: quotation.observations,
    type: quotationCategoriesToTypeList(quotation),
    userName: users.find((user) => user.id === quotation.userId)?.userName ?? "",
});

const normalizeAdminRole = (adminRole) => {
    return adminRole === true || adminRole === "true" || adminRole === "Admin";
};

const vehicleCategories = new Set(["Caddy / 3.5T Box", "3.5T CurtainSide", "7.5T Truck - 24T Truck"]);

export const normalizeVehicleCategory = (category) => {
    const normalizedCategory = String(category ?? "").trim();

    if (["Caddy", "3.5T", "3.5T Box"].includes(normalizedCategory)) {
        return "Caddy / 3.5T Box";
    }

    return normalizedCategory;
};

const isValidAvailabilityDate = (date) => {
    return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date);
};

const getTimeZoneOffsetMs = (date, timeZone) => {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
    }).formatToParts(date);

    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const zonedTimestamp = Date.UTC(
        Number(values.year),
        Number(values.month) - 1,
        Number(values.day),
        Number(values.hour),
        Number(values.minute),
        Number(values.second)
    );

    return zonedTimestamp - date.getTime();
};

const zonedDateTimeToUtc = (date, time, timeZone = process.env.AVAILABILITY_TIME_ZONE || "Europe/Bucharest") => {
    const [year, month, day] = date.split("-").map(Number);
    const [hour, minute, secondAndMs] = time.split(":");
    const [second, millisecond = "0"] = secondAndMs.split(".");
    const utcGuess = new Date(Date.UTC(
        year,
        month - 1,
        day,
        Number(hour),
        Number(minute),
        Number(second),
        Number(millisecond.padEnd(3, "0"))
    ));
    const offset = getTimeZoneOffsetMs(utcGuess, timeZone);

    return new Date(utcGuess.getTime() - offset);
};

const addDaysToDateString = (date, days) => {
    const [year, month, day] = date.split("-").map(Number);
    const utcDate = new Date(Date.UTC(year, month - 1, day + days));

    return [
        utcDate.getUTCFullYear(),
        String(utcDate.getUTCMonth() + 1).padStart(2, "0"),
        String(utcDate.getUTCDate()).padStart(2, "0"),
    ].join("-");
};

const getAvailabilityExpiresAt = (availableDate) => {
    const nextDay = addDaysToDateString(availableDate, 1);

    return zonedDateTimeToUtc(nextDay, "00:00:00.000").toISOString();
};

const normalizeAvailabilityEntry = (entry) => ({
    country: String(entry?.country ?? "").trim().toUpperCase(),
    postalCode: String(entry?.postalCode ?? "").trim(),
    city: String(entry?.city ?? "").trim(),
    vehicleCategory: normalizeVehicleCategory(entry?.vehicleCategory),
    availabilityDate: String(entry?.availabilityDate ?? "").trim(),
});

const validateAvailabilityEntry = (entry, index) => {
    const missingFields = [];

    if (!entry.country) missingFields.push("country");
    if (!entry.city && !entry.postalCode) missingFields.push("city or postalCode");
    if (!entry.vehicleCategory) missingFields.push("vehicleCategory");
    if (entry.availabilityDate && !isValidAvailabilityDate(entry.availabilityDate)) {
        return {
            index,
            message: "Invalid availabilityDate",
        };
    }

    if (missingFields.length) {
        return {
            index,
            message: `Missing required fields: ${missingFields.join(", ")}`,
        };
    }

    if (!vehicleCategories.has(entry.vehicleCategory)) {
        return {
            index,
            message: "Invalid vehicle category",
        };
    }

    return null;
};

const toAvailabilityMapResponse = (availability, companiesById = new Map()) => ({
    id: availability.id,
    companyId: availability.companyId,
    companyName: availability.companyName || "",
    emailAddress: availability.emailAddress || companiesById.get(availability.companyId)?.emailAddress || "",
    phoneNumber: availability.phoneNumber || companiesById.get(availability.companyId)?.phoneNumber || "",
    country: availability.country,
    postalCode: availability.postalCode,
    city: availability.city,
    latitude: Number(availability.latitude),
    longitude: Number(availability.longitude),
    vehicleCategory: normalizeVehicleCategory(availability.vehicleCategory),
    quantity: availability.quantity,
    notes: availability.notes,
    availableDate: availability.availableDate,
    expiresAt: availability.expiresAt,
    createdAt: availability.createdAt,
});

const geocodeAvailabilityEntry = async (entry) => {
    if (!process.env.GEOAPIFY_API_KEY) {
        throw new Error("GEOAPIFY_API_KEY is not configured");
    }

    const params = new URLSearchParams({
        limit: "1",
        format: "json",
        apiKey: process.env.GEOAPIFY_API_KEY,
    });

    if (entry.city) {
        params.set("city", entry.city);
    }

    if (entry.postalCode) {
        params.set("postcode", entry.postalCode);
    }

    if (entry.country) {
        params.set("filter", `countrycode:${entry.country.toLowerCase()}`);
    }

    const response = await fetch(`https://api.geoapify.com/v1/geocode/search?${params.toString()}`);

    if (!response.ok) {
        throw new Error(`Geoapify request failed with status ${response.status}`);
    }

    const result = await response.json();
    const location = result?.results?.[0];

    if (!location || typeof location.lat !== "number" || typeof location.lon !== "number") {
        return null;
    }

    return {
        latitude: location.lat,
        longitude: location.lon,
        formattedAddress: location.formatted ?? "",
    };
};

const geocodeAvailabilityEntryWithFallback = async (entry) => {
    const directCoordinates = await geocodeAvailabilityEntry(entry);

    if (directCoordinates) {
        return directCoordinates;
    }

    if (!entry.postalCode || !entry.city) {
        return null;
    }

    return geocodeAvailabilityEntry({
        ...entry,
        postalCode: "",
    });
};

const escapeHtml = (value) => {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
};

const normalizeEmail = (value) => {
    return String(value ?? "").trim().toLowerCase();
};

const getPublicBaseUrl = (req) => {
    return process.env.PUBLIC_BACKEND_URL || `${req.protocol}://${req.get("host")}`;
};

const createCompanySignInResponse = async (company, password) => {
    if (!isPasswordHash(company.password)) {
        await supabase
            .from("Companies")
            .update({ password: hashPassword(password) })
            .eq("id", company.id);
    }

    const token = jwt.sign({
        id: company.id,
        userName: company.emailAddress,
        emailAddress: company.emailAddress,
        userType: "external",
        companyName: company.name,
        phoneNumber: company.phoneNumber || "",
        adminRole: false,
    }, process.env.ACCESS_TOKEN_SECRET, { expiresIn: "8h" });

    return {
        token,
        user: {
            id: company.id,
            userName: company.emailAddress,
            emailAddress: company.emailAddress,
            userType: "external",
            companyName: company.name,
            phoneNumber: company.phoneNumber || "",
            adminRole: false,
        },
    };
};

const createUnsubscribeUrl = (req, company) => {
    if (!process.env.ACCESS_TOKEN_SECRET) {
        throw new Error("ACCESS_TOKEN_SECRET is not configured");
    }

    const token = jwt.sign(
        {
            companyId: company.id,
            emailAddress: company.emailAddress,
            purpose: "unsubscribe",
        },
        process.env.ACCESS_TOKEN_SECRET
    );

    return `${getPublicBaseUrl(req)}/unsubscribe?token=${encodeURIComponent(token)}`;
};

dbRouter.post("/signIn", async (req, res) => {
    const { userName, password } = req.body;
    const loginIdentifier = String(userName ?? "").trim();

    if (!process.env.ACCESS_TOKEN_SECRET) {
        return res.status(500).json({ error: "ACCESS_TOKEN_SECRET is not configured" });
    }

    if (!loginIdentifier || typeof password !== "string") {
        return res.status(400).json({ error: "Username/email and password are required" });
    }

    const { data: user, error } = await supabase
        .from("Users")
        .select("*")
        .eq("userName", loginIdentifier)
        .maybeSingle();

    if (error) return res.status(500).json({ error: error.message });

    if (user && verifyPassword(password, user.password)) {
        if (!isPasswordHash(user.password)) {
            await supabase
                .from("Users")
                .update({ password: hashPassword(password) })
                .eq("id", user.id);
        }

        const token = jwt.sign({
            id: user.id,
            userName: user.userName,
            userType: "internal",
            adminRole: user.adminRole,
        }, process.env.ACCESS_TOKEN_SECRET, { expiresIn: "8h" });

        return res.json({
            token,
            user: {
                id: user.id,
                userName: user.userName,
                userType: "internal",
                adminRole: user.adminRole,
            },
        });
    }

    const { data: company, error: companyError } = await supabase
        .from("Companies")
        .select("*")
        .ilike("emailAddress", loginIdentifier)
        .not("password", "is", null)
        .limit(1)
        .maybeSingle();

    if (companyError) return res.status(500).json({ error: companyError.message });

    if (company && verifyPassword(password, company.password)) {
        const response = await createCompanySignInResponse(company, password);
        return res.json(response);
    }

    return res.status(401).json(false);
});

dbRouter.post("/api/v1/external/register", async (req, res) => {
    if (Object.hasOwn(req.body, 'internalTestCategory') || Object.hasOwn(req.body, 'is_test')) {
        return res.status(400).json({ error: 'Choose a carrier vehicle category.' });
    }
    const emailAddress = normalizeEmail(req.body.emailAddress);
    const password = String(req.body.password ?? "");
    const companyName = String(req.body.companyName ?? "").trim();
    const phoneNumber = String(req.body.phoneNumber ?? "").trim();
    const caddyCategory = req.body.caddyCategory === true || req.body.threeTonnCategory === true;
    const threeTonnCategory = caddyCategory;
    const sevenTonnCategory = req.body.sevenTonnCategory === true;

    if (!process.env.ACCESS_TOKEN_SECRET) {
        return res.status(500).json({ error: "ACCESS_TOKEN_SECRET is not configured" });
    }

    if (
        !emailAddress || !emailAddress.includes("@") || password.length < 8 || !companyName || !phoneNumber
        || (!caddyCategory && !threeTonnCategory && !sevenTonnCategory)
    ) {
        return res.status(400).json({
            error: "Email address, password with at least 8 characters, company name, phone number, and at least one category are required",
        });
    }

    const { data: existingCompany, error: existingCompanyError } = await supabase
        .from("Companies")
        .select("id, password")
        .ilike("emailAddress", emailAddress)
        .order("id", { ascending: true })
        .limit(1)
        .maybeSingle();

    if (existingCompanyError) {
        return res.status(500).json({ error: existingCompanyError.message });
    }

    if (existingCompany?.password) {
        return res.status(409).json({ error: "An account already exists for this email address" });
    }

    const accountValues = {
        emailAddress,
        password: hashPassword(password),
        name: companyName,
        phoneNumber,
        caddyCategory,
        threeTonnCategory,
        sevenTonnCategory,
    };
    const accountQuery = existingCompany
        ? supabase.from("Companies").update(accountValues).eq("id", existingCompany.id)
        : supabase.from("Companies").insert({ ...accountValues, country: "", fiscalCode: "" });
    const { data: companyAccount, error: companyAccountError } = await accountQuery
        .select("*")
        .single();

    if (companyAccountError) {
        if (companyAccountError.code === "23505") {
            return res.status(409).json({ error: "An account already exists for this email address" });
        }

        return res.status(500).json({ error: companyAccountError.message });
    }

    const response = await createCompanySignInResponse(companyAccount, password);
    return res.status(201).json(response);
});

dbRouter.get("/api/v1/auth/me", requireAuthenticatedUser, async (req, res) => {
    res.json({
        id: req.user.user.id,
        userName: req.user.user.userName,
        adminRole: req.user.user.adminRole,
    });
});

dbRouter.get("/getAllUsers", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { data, error } = await supabase
        .from("Users")
        .select("id, userName, adminRole")
        .order("id", { ascending: true });

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json(data);
});

dbRouter.get("/api/v1/internal/availability-companies", requireAuthenticatedUser, requireInternalUser, async (req, res) => {
    const { data, error } = await supabase
        .from("Companies")
        .select("id, name, emailAddress")
        .not("name", "is", null)
        .order("name", { ascending: true });

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json((data ?? []).map((company) => ({
        id: company.id,
        companyName: company.name,
        emailAddress: company.emailAddress || "",
    })));
});

const handleCreateUser = async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { newUserName, userName, password, adminRole = false } = req.body;
    const normalizedUserName = newUserName ?? userName;

    if (!normalizedUserName || typeof password !== "string" || password.length < 8) {
        return res.status(400).json(false);
    }

    const { error } = await supabase
        .from("Users")
        .insert({
            userName: normalizedUserName,
            password: hashPassword(password),
            adminRole: normalizeAdminRole(adminRole),
        });

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json(true);
};

dbRouter.post("/addUser", handleCreateUser);
dbRouter.post("/createUser", handleCreateUser);

dbRouter.post("/editUser", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { id, newUsername, userName, password, adminRole = false } = req.body;
    const normalizedUserName = newUsername ?? userName;

    if (!id || !normalizedUserName || (password && password.length < 8)) {
        return res.status(400).json(false);
    }

    const updates = {
        userName: normalizedUserName,
        adminRole: normalizeAdminRole(adminRole),
    };

    if (password) updates.password = hashPassword(password);

    const { error } = await supabase
        .from("Users")
        .update(updates)
        .eq("id", id);

    if (error) return res.status(500).json({ error: error.message });

    res.json(true);
});

dbRouter.post("/deleteUser", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { id } = req.body;

    if (!id) {
        return res.status(400).json(false);
    }

    const { error } = await supabase
        .from("Users")
        .delete()
        .eq("id", id);

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json(true);
});

dbRouter.get("/unsubscribe", async (req, res) => {
    const { token } = req.query;

    if (!token || !process.env.ACCESS_TOKEN_SECRET) {
        return res.status(400).send("Invalid unsubscribe link.");
    }

    let payload;

    try {
        payload = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
    } catch {
        return res.status(400).send("Invalid or expired unsubscribe link.");
    }

    if (payload.purpose !== "unsubscribe" || !payload.companyId) {
        return res.status(400).send("Invalid unsubscribe link.");
    }

    const { data: company, error: companyError } = await supabase
        .from("Companies")
        .select("id, name, emailAddress, unsubscribed")
        .eq("id", payload.companyId)
        .maybeSingle();

    if (companyError) {
        return res.status(500).send("Unable to process unsubscribe request.");
    }

    if (!company) {
        return res.status(404).send("Company not found.");
    }

    if (!company.unsubscribed) {
        const { error: updateError } = await supabase
            .from("Companies")
            .update({ unsubscribed: true })
            .eq("id", company.id);

        if (updateError) {
            return res.status(500).send("Unable to unsubscribe this email address.");
        }
    }

    if (process.env.SMTP2GO_FROM_EMAIL) {
        try {
            const companyName = company.name || "Unknown";

            await sendEmail({
                to: process.env.SMTP2GO_FROM_EMAIL,
                subject: `Unsubscribe request: ${company.emailAddress}`,
                text: [
                    "A company unsubscribed from ByExpress transport offers.",
                    "",
                    `Company: ${companyName}`,
                    `Email: ${company.emailAddress}`,
                    `Company ID: ${company.id}`,
                ].join("\n"),
                html: `
                    <p>A company unsubscribed from ByExpress transport offers.</p>
                    <p><strong>Company:</strong> ${escapeHtml(companyName)}</p>
                    <p><strong>Email:</strong> ${escapeHtml(company.emailAddress)}</p>
                    <p><strong>Company ID:</strong> ${escapeHtml(company.id)}</p>
                `,
            });
        } catch (notificationError) {
            console.error("Failed to send unsubscribe notification", notificationError);
        }
    }

    res.send(`
        <!doctype html>
        <html>
            <head>
                <meta charset="utf-8" />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <title>Unsubscribed</title>
                <style>
                    body { margin: 0; font-family: Arial, Helvetica, sans-serif; background: #f4f7fb; color: #172033; }
                    .card { max-width: 560px; margin: 80px auto; background: #ffffff; border: 1px solid #d8e3ef; border-radius: 12px; padding: 32px; text-align: center; }
                    h1 { margin: 0 0 12px; color: #0b2a5b; }
                    p { margin: 0; line-height: 1.5; }
                </style>
            </head>
            <body>
                <div class="card">
                    <h1>You have been unsubscribed</h1>
                    <p>${escapeHtml(company.emailAddress)} will no longer receive ByExpress transport offers.</p>
                </div>
            </body>
        </html>
    `);
});

dbRouter.get("/getAllCompanies", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const offset = Math.max(Number.parseInt(req.query.offset, 10) || 0, 0);
    const search = String(req.query.search ?? "").trim().slice(0, 200);
    const { data, error } = await supabase.rpc("get_company_directory_internal", {
        p_search: search,
        p_three_tonn: req.query.threeTonnCategory === "true" || req.query.caddyCategory === "true",
        p_seven_tonn: req.query.sevenTonnCategory === "true",
        p_caddy: req.query.threeTonnCategory === "true" || req.query.caddyCategory === "true",
        p_none: req.query.noneCategory === "true",
        p_internal: req.query.internalTestCategory === "true",
        p_limit: 30,
        p_offset: offset,
    });

    if (error) return res.status(500).json({ error: error.message });

    const rows = data ?? [];
    const total = Number(rows[0]?.total_count ?? 0);
    const items = rows.map(({ total_count, ...company }) => company);

    res.json({
        items,
        total,
        hasMore: offset + items.length < total,
    });
});

dbRouter.post("/addCompany", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;
    const details = companyDetailValues(req.body);
    if (!details) return res.status(400).json({ error: 'Contact person must be text up to 255 characters and address up to 1,000 characters.' });

    const {
        name,
        country,
        fiscalCode,
        emailAddress,
        phoneNumber = "",
        password,
        threeTonnCategory = false,
        sevenTonnCategory = false,
        caddyCategory = false,
    } = req.body;

    if (!name || !country || !fiscalCode || !emailAddress) {
        return res.status(400).json(false);
    }

    const normalizedPassword = String(password ?? "");

    if (normalizedPassword && normalizedPassword.length < 8) {
        return res.status(400).json({ error: "Password must have at least 8 characters" });
    }

    const { error } = await supabase
        .from("Companies")
        .insert({
            name,
            country,
            fiscalCode,
            emailAddress,
            contactPerson: details.contactPerson ?? '',
            address: details.address ?? '',
            is_test: details.is_test ?? false,
            phoneNumber: String(phoneNumber).trim(),
            password: normalizedPassword ? hashPassword(normalizedPassword) : null,
            threeTonnCategory: threeTonnCategory === true || caddyCategory === true,
            sevenTonnCategory: Boolean(sevenTonnCategory),
            caddyCategory: threeTonnCategory === true || caddyCategory === true,
        });

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json(true);
});

dbRouter.post("/editCompany", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;
    const details = companyDetailValues(req.body);
    if (!details) return res.status(400).json({ error: 'Contact person must be text up to 255 characters and address up to 1,000 characters.' });

    const {
        id,
        name,
        country,
        fiscalCode,
        emailAddress,
        phoneNumber = "",
        password,
        threeTonnCategory = false,
        sevenTonnCategory = false,
        caddyCategory = false,
    } = req.body;

    if (!id || !name || !emailAddress) {
        return res.status(400).json(false);
    }

    const normalizedPassword = String(password ?? "");

    if (normalizedPassword && normalizedPassword.length < 8) {
        return res.status(400).json({ error: "Password must have at least 8 characters" });
    }

    const updates = {
        ...details,
        name,
        country,
        fiscalCode,
        emailAddress,
        phoneNumber: String(phoneNumber).trim(),
        threeTonnCategory: threeTonnCategory === true || caddyCategory === true,
        sevenTonnCategory: Boolean(sevenTonnCategory),
        caddyCategory: threeTonnCategory === true || caddyCategory === true,
    };

    if (normalizedPassword) updates.password = hashPassword(normalizedPassword);

    const { error } = await supabase
        .from("Companies")
        .update(updates)
        .eq("id", id);

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json(true);
});

dbRouter.post("/deleteCompany", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { id } = req.body;

    if (!id) {
        return res.status(400).json(false);
    }

    const { error } = await supabase
        .from("Companies")
        .delete()
        .eq("id", id);

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json(true);
});

dbRouter.post("/queueEmail", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { to, subject, text, html, template, templateData, metadata = {} } = req.body;

    try {
        const messageId = await enqueueEmailJob({ to, subject, text, html, template, templateData, metadata });
        res.json({ queued: true, messageId });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

dbRouter.post("/queueCompanyEmailCampaign", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    const {
        subject,
        text,
        html,
        template,
        templateData = {},
        observations,
        companyIds = [],
        threeTonnCategory = false,
        sevenTonnCategory = false,
        caddyCategory = false,
        internalTestCategory = false,
    } = req.body;

    if (!template && (!subject || (!text && !html))) {
        return res.status(400).json(false);
    }

    const selectedCategoryFilters = [
        (threeTonnCategory === true || caddyCategory === true) ? "threeTonnCategory.eq.true" : null,
        sevenTonnCategory === true ? "sevenTonnCategory.eq.true" : null,
        (threeTonnCategory === true || caddyCategory === true) ? "caddyCategory.eq.true" : null,
    ].filter(Boolean);

    if (typeof internalTestCategory !== 'boolean' || (internalTestCategory && selectedCategoryFilters.length)) {
        return res.status(400).json({ error: 'Select Internal / Test on its own.' });
    }
    if (internalTestCategory) selectedCategoryFilters.push('is_test.eq.true');

    if (!selectedCategoryFilters.length) {
        return res.status(400).json({ error: "Select at least one vehicle category" });
    }

    if (template === "quotationRequest") {
        const error = quotationScheduleError(templateData?.loading, templateData?.delivery);
        if (error) return res.status(400).json({ error });
    }

    let query = supabase
        .from("Companies")
        .select("id, name, emailAddress, threeTonnCategory, sevenTonnCategory, caddyCategory, is_test, unsubscribed")
        .or("unsubscribed.is.false,unsubscribed.is.null");

    if (!internalTestCategory) query = query.or('is_test.is.false,is_test.is.null');

    if (companyIds.length) {
        query = query.in("id", companyIds);
    }

    if (selectedCategoryFilters.length === 1) {
        const [column] = selectedCategoryFilters[0].split(".");
        query = query.eq(column, true);
    } else {
        query = query.or(selectedCategoryFilters.join(","));
    }

    const { data: companies, error } = await query;

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    let offerQuotation;
    if (template === "quotationRequest") {
        const { data, error: quoteError } = await supabase.from("Quotations")
            .select("id, offersStatus, offersCloseAt").eq("id", Number(templateData.loadOrder)).maybeSingle();
        if (quoteError) return res.status(500).json({ error: "Unable to load quotation" });
        if (!data) return res.status(404).json({ error: "Quotation is unavailable" });
        if (data.offersStatus !== "open" || Date.parse(data.offersCloseAt) <= Date.now()) {
            return res.status(410).json({ error: "This quotation is no longer accepting offers" });
        }
        offerQuotation = data;
    }

    console.log("Queue campaign observations present:", Boolean(String(observations ?? templateData.observations ?? "").trim()));

    const recipients = companies.filter((company) => company.emailAddress && (internalTestCategory ? company.is_test === true : company.is_test !== true));
    const privateLinks = offerQuotation ? await createQuotationOfferLinks(supabase, offerQuotation, recipients) : [];
    const jobs = recipients
        .map((company, index) => ({
            to: company.emailAddress,
            subject,
            text,
            html,
            template,
            templateData: {
                ...templateData,
                observations: observations ?? templateData.observations ?? "",
                unsubscribeUrl: createUnsubscribeUrl(req, company),
                company,
                offerUrl: privateLinks[index],
            },
            metadata: {
                companyId: company.id,
                companyName: company.name,
                campaignType: "company",
                internalTestCategory,
            },
        }));

    try {
        const queued = await enqueueEmailJobs(jobs);
        res.json({ queued: true, count: queued.length, jobs: queued });
    } catch (queueError) {
        res.status(500).json({ error: queueError.message });
    }
});

dbRouter.post("/queueUncategorizedCompanyEmail", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;

    let message;
    try {
        message = normalizeUncategorizedCompanyMessage(req.body.message);
    } catch (validationError) {
        return res.status(400).json({ error: validationError.message });
    }

    const { data: companies, error } = await supabase
        .from("Companies")
        .select("id, name, emailAddress, threeTonnCategory, sevenTonnCategory, caddyCategory, is_test, unsubscribed")
        .or("unsubscribed.is.false,unsubscribed.is.null");

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    const jobs = buildUncategorizedCompanyEmailJobs(
        companies,
        message,
        (company) => createUnsubscribeUrl(req, company),
    );

    try {
        const queued = await enqueueEmailJobs(jobs);
        return res.json({ queued: true, count: queued.length });
    } catch (queueError) {
        return res.status(500).json({ error: queueError.message });
    }
});

dbRouter.post("/api/v1/availability", requireAuthenticatedInternalOrExternalUser, async (req, res) => {
    const { availabilityDate, entries = [] } = req.body;
    const requestedCompanyId = Number(req.body.companyId);
    let availabilityOwner = null;

    if (!isValidAvailabilityDate(availabilityDate)) {
        return res.status(400).json({ error: "A valid availabilityDate is required" });
    }

    if (req.externalUser) {
        availabilityOwner = {
            companyName: req.externalUser.user.companyName,
            emailAddress: req.externalUser.user.emailAddress,
            companyId: req.externalUser.user.id,
        };
    } else if (req.user) {
        if (!Number.isInteger(requestedCompanyId) || requestedCompanyId <= 0) {
            return res.status(400).json({ error: "A valid companyId is required when publishing availability as an internal user" });
        }

        const { data: selectedCompany, error: selectedCompanyError } = await supabase
            .from("Companies")
            .select("id, emailAddress, name")
            .eq("id", requestedCompanyId)
            .maybeSingle();

        if (selectedCompanyError) {
            return res.status(500).json({ error: selectedCompanyError.message });
        }

        if (!selectedCompany) {
            return res.status(400).json({ error: "Selected company was not found" });
        }

        availabilityOwner = {
            companyName: selectedCompany.name,
            emailAddress: selectedCompany.emailAddress || "",
            companyId: selectedCompany.id,
        };
    }

    if (!Array.isArray(entries) || entries.length === 0) {
        return res.status(400).json({ error: "At least one availability entry is required" });
    }

    const normalizedEntries = entries
        .map((entry) => {
            const normalizedEntry = normalizeAvailabilityEntry(entry);

            return {
                ...normalizedEntry,
                availabilityDate: normalizedEntry.availabilityDate || availabilityDate,
            };
        })
        .filter((entry) => entry.country || entry.postalCode || entry.city || entry.vehicleCategory);

    if (!normalizedEntries.length) {
        return res.status(400).json({ error: "At least one completed availability entry is required" });
    }

    const validationErrors = normalizedEntries
        .map((entry, index) => validateAvailabilityEntry(entry, index))
        .filter(Boolean);

    if (validationErrors.length) {
        return res.status(400).json({ error: "Invalid availability entries", details: validationErrors });
    }

    const geocodedEntries = [];
    const skippedEntries = [];

    try {
        for (const [index, entry] of normalizedEntries.entries()) {
            const coordinates = await geocodeAvailabilityEntryWithFallback(entry);

            if (!coordinates) {
                skippedEntries.push({
                    index,
                    entry,
                    message: `No coordinates found for ${entry.postalCode}, ${entry.city}, ${entry.country}`,
                });
                continue;
            }

            geocodedEntries.push({ ...entry, ...coordinates });
        }
    } catch (error) {
        console.error("Availability geocoding failed", error);
        return res.status(502).json({ error: error.message || "Availability geocoding failed" });
    }

    if (!geocodedEntries.length) {
        return res.status(400).json({
            error: "Unable to geocode any availability entries",
            skipped: skippedEntries,
        });
    }

    const rows = geocodedEntries.map((entry) => ({
        companyName: availabilityOwner.companyName,
        emailAddress: availabilityOwner.emailAddress,
        companyId: availabilityOwner.companyId,
        country: entry.country,
        city: entry.city,
        postalCode: entry.postalCode,
        latitude: entry.latitude,
        longitude: entry.longitude,
        vehicleCategory: entry.vehicleCategory,
        quantity: 1,
        notes: entry.formattedAddress,
        availableDate: entry.availabilityDate,
        expiresAt: getAvailabilityExpiresAt(entry.availabilityDate),
        status: "active",
    }));

    const { data, error } = await supabase
        .from("VehicleAvailability")
        .insert(rows)
        .select("*");

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.status(201).json({
        created: true,
        count: data.length,
        skippedCount: skippedEntries.length,
        skipped: skippedEntries,
        availability: data,
    });
});

dbRouter.get("/api/v1/internal/availability", requireAuthenticatedUser, requireInternalUser, async (req, res) => {
    const now = new Date().toISOString();
    const { availableDate } = req.query;

    if (availableDate && !isValidAvailabilityDate(availableDate)) {
        return res.status(400).json({ error: "availableDate must use YYYY-MM-DD format" });
    }

    let availabilityQuery = supabase
        .from("VehicleAvailability")
        .select("*")
        .eq("status", "active")
        .gt("expiresAt", now)
        .not("latitude", "is", null)
        .not("longitude", "is", null);

    if (availableDate) {
        availabilityQuery = availabilityQuery.eq("availableDate", availableDate);
    }

    const { data: availabilityRows, error: availabilityError } = await availabilityQuery
        .order("availableDate", { ascending: true })
        .order("createdAt", { ascending: false });

    if (availabilityError) {
        return res.status(500).json({ error: availabilityError.message });
    }

    const companyIds = [...new Set(
        (availabilityRows ?? [])
            .map((row) => row.companyId)
            .filter(Boolean)
    )];
    let companiesById = new Map();

    if (companyIds.length) {
        const { data: companies, error: companiesError } = await supabase
            .from("Companies")
            .select("id, emailAddress, phoneNumber")
            .in("id", companyIds);

        if (companiesError) {
            return res.status(500).json({ error: companiesError.message });
        }

        companiesById = new Map(companies.map((company) => [company.id, company]));
    }

    res.json((availabilityRows ?? []).map((availability) => toAvailabilityMapResponse(availability, companiesById)));
});

dbRouter.post("/addQuotation", requireAuthenticatedUser, requireInternalUser, async (req, res) => {
    const {
        quotationNumber,
        senderPostalCode,
        senderCity,
        senderCountry,
        senderDate,
        senderTime,
        receiverPostalCode,
        receiverCity,
        receiverCountry,
        receiverDate,
        receiverTime,
        goods = [],
        threeTonnCategory = false,
        sevenTonnCategory = false,
        caddyCategory = false,
        internalTestCategory = false,
        observations = "",
    } = req.body;

    if (typeof internalTestCategory !== 'boolean' || (internalTestCategory && [threeTonnCategory, sevenTonnCategory, caddyCategory].some(value => value === true))) {
        return res.status(400).json({ error: 'Select Internal / Test on its own.' });
    }

    const scheduleError = quotationScheduleError(
        { date: senderDate, time: senderTime },
        { date: receiverDate, time: receiverTime },
    );
    if (scheduleError) return res.status(400).json({ error: scheduleError });

    console.log("Add quotation observations present:", Boolean(String(observations).trim()));

    const { error: quotationError } = await supabase
        .from("Quotations")
        .insert({
            id: quotationNumber,
            userId: req.user.user.id,
            senderPostalCode,
            senderCity,
            senderCountry,
            senderDate,
            senderTime,
            receiverPostalCode,
            receiverCity,
            receiverCountry,
            receiverDate,
            receiverTime,
            threeTonnCategory: threeTonnCategory === true || caddyCategory === true,
            sevenTonnCategory: Boolean(sevenTonnCategory),
            caddyCategory: threeTonnCategory === true || caddyCategory === true,
            internalTestCategory,
            observations,
        });

    if (quotationError) {
        return res.status(500).json({ error: quotationError.message });
    }

    const goodsRows = goods.map((good) => ({
        quotationNumber,
        goodsType: good.type,
        goodsNumber: Number(good.number),
        goodsLength: Number(good.length),
        goodsWidth: Number(good.width),
        goodsHeight: Number(good.height),
        goodsWeight: Number(good.weight),
        goodsStack: Boolean(good.stack),
    }));

    if (goodsRows.length) {
        const { error: goodsError } = await supabase
            .from("Goods")
            .insert(goodsRows);

        if (goodsError) {
            await supabase.from("Quotations").delete().eq("id", quotationNumber);
            return res.status(500).json({ error: goodsError.message });
        }
    }

    res.json({
        created: true,
        observations,
    });
});

dbRouter.get("/api/v1/internal/email-allowance", requireAuthenticatedUser, async (req, res) => {
    try {
        res.json(await getEmailAllowance(supabase));
    } catch (error) {
        console.error("Unable to load email allowance", error);
        res.status(500).json({ error: "Unable to load email allowance" });
    }
});

dbRouter.put("/api/v1/internal/email-allowance", async (req, res) => {
    if (!(await requireAdmin(req, res))) return;
    const validationError = validateAllowance(req.body);
    if (validationError) return res.status(400).json({ error: validationError });
    try {
        const { error } = await supabase.from("email_allowance").update({
            monthly_limit: req.body.monthlyLimit, reset_date: req.body.resetDate,
        }).eq("id", true);
        if (error) throw error;
        res.json(await getEmailAllowance(supabase));
    } catch (error) {
        console.error("Unable to save email allowance", error);
        res.status(500).json({ error: "Unable to save email allowance" });
    }
});

dbRouter.get("/api/v1/internal/quotations", requireAuthenticatedUser, requireInternalUser, async (req, res) => {
    const { before, search = "" } = req.query;
    if ((before !== undefined && (typeof before !== "string" || !/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before))))
        || typeof search !== "string" || search.length > 100) {
        return res.status(400).json({ error: "Invalid quotation history filters" });
    }

    const pageSize = 15;
    let query = supabase
        .from("Quotations")
        .select("*")
        .order("id", { ascending: false })
        .limit(pageSize + 1);
    if (before) query = query.lt("id", Number(before));
    const term = search.trim();
    if (term) {
        // Quote the PostgREST value so commas/parentheses cannot change filter structure.
        const pattern = JSON.stringify(`%${term.replace(/[\\%_]/g, "\\$&")}%`);
        const filters = ["senderCity", "receiverCity", "senderPostalCode", "receiverPostalCode"]
            .map(column => `${column}.ilike.${pattern}`);
        if (/^\d+$/.test(term) && Number(term) <= 2147483647) filters.push(`id.eq.${Number(term)}`);
        query = query.or(filters.join(","));
    }
    const { data: rows, error: quotationsError } = await query;

    if (quotationsError) {
        console.error("Unable to load quotation history", quotationsError);
        return res.status(500).json({ error: "Unable to load quotations" });
    }

    const quotations = rows.slice(0, pageSize);
    const hasMore = rows.length > pageSize;
    if (!quotations.length) return res.json({ items: [], hasMore: false, nextBefore: null });

    const { data: goods, error: goodsError } = await supabase
        .from("Goods")
        .select("*")
        .in("quotationNumber", quotations.map(quotation => quotation.id));

    if (goodsError) {
        console.error("Unable to load quotation goods", goodsError);
        return res.status(500).json({ error: "Unable to load quotations" });
    }

    const userIds = [...new Set(quotations.map(quotation => quotation.userId).filter(id => id != null))];
    const { data: users, error: usersError } = userIds.length ? await supabase
        .from("Users")
        .select("id, userName")
        .in("id", userIds) : { data: [], error: null };

    if (usersError) {
        console.error("Unable to load quotation users", usersError);
        return res.status(500).json({ error: "Unable to load quotations" });
    }

    res.json({
        items: quotations.map(quotation => toQuotationResponse(quotation, goods, users)),
        hasMore,
        nextBefore: hasMore ? quotations.at(-1).id : null,
    });
});

dbRouter.get("/getLastNumber", requireAuthenticatedUser, requireInternalUser, async (req, res) => {
    const { data, error } = await supabase
        .from("Quotations")
        .select("id")
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();

    if (error) {
        return res.status(500).json({ error: error.message });
    }

    res.json(data?.id ?? 9999);
});
