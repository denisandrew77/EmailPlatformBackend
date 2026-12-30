import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";

const issuer = "byexpress-quotation-links";
const audience = "byexpress-offer-form";
const purpose = "submit-quotation-offers";

const secret = () => {
    const value = process.env.QUOTE_LINK_SECRET;
    if (!value || Buffer.byteLength(value) < 32) throw new Error("Configure a random QUOTE_LINK_SECRET of at least 32 bytes");
    return value;
};

export function createQuotationOfferLink(quotation, company) {
    const quotationId = Number(quotation.id);
    const companyId = Number(company.id);
    const emailAddress = String(company.emailAddress || "").trim().toLowerCase();
    const remaining = Math.floor((Date.parse(quotation.offersCloseAt) - Date.now()) / 1000);
    if (!Number.isSafeInteger(quotationId) || quotationId <= 0 || !Number.isSafeInteger(companyId) || companyId <= 0
        || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress) || emailAddress.length > 254
        || quotation.offersStatus !== "open" || !Number.isFinite(remaining) || remaining < 1) {
        throw new Error("An open quotation and a valid recipient company are required");
    }
    const url = new URL(process.env.OFFER_FORM_URL || "https://quote.byexpressautomation.com");
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("OFFER_FORM_URL must use HTTPS without credentials");
    const token = jwt.sign({ purpose, quotationId, companyId, emailAddress }, secret(), {
        algorithm: "HS256", issuer, audience, jwtid: randomUUID(), expiresIn: Math.min(remaining, 7 * 86400),
    });
    // Fragments aren't sent to the static host or included in HTTP referrers.
    url.search = "";
    url.hash = new URLSearchParams({ token }).toString();
    return url.toString();
}

export function verifyQuotationOfferToken(token) {
    const payload = jwt.verify(token, secret(), { algorithms: ["HS256"], issuer, audience, maxAge: "7d" });
    if (payload.purpose !== purpose || !Number.isSafeInteger(payload.quotationId) || payload.quotationId <= 0
        || !Number.isSafeInteger(payload.companyId) || payload.companyId <= 0
        || typeof payload.emailAddress !== "string" || typeof payload.jti !== "string") {
        throw new Error("Invalid quotation link");
    }
    return payload;
}
