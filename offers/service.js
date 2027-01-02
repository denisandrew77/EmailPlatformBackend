import { randomUUID } from "node:crypto";
import { createQuotationOfferLink, hashQuotationOfferCode } from "./links.js";

export class OfferError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function check(error) {
    if (!error) return;
    const messages = {
        PT404: [404, "Quotation is unavailable"],
        PT410: [410, "This quotation is no longer accepting offers"],
        PT400: [400, "Unable to submit an offer for this quotation and email"],
        PT409: [409, "This submission ID has already been used for a different offer"],
    };
    if (messages[error.code]) throw new OfferError(...messages[error.code]);
    throw error;
}

export function createOfferService(database) {
    const quotation = async (id) => {
        const { data, error } = await database.from("Quotations")
            .select("id, offersStatus, offersCloseAt").eq("id", id).maybeSingle();
        check(error);
        if (!data) throw new OfferError(404, "Quotation is unavailable");
        if (data.offersStatus !== "open" || Date.parse(data.offersCloseAt) <= Date.now()) {
            throw new OfferError(410, "This quotation is no longer accepting offers");
        }
        return data;
    };
    const company = async (id) => {
        const { data, error } = await database.from("Companies").select("id, emailAddress").eq("id", id).maybeSingle();
        check(error);
        if (!data?.emailAddress) throw new OfferError(404, "Quotation link is unavailable");
        return { ...data, emailAddress: data.emailAddress.trim().toLowerCase() };
    };
    const recipient = async (token) => {
        const tokenHash = hashQuotationOfferCode(token);
        const { data: link, error } = await database.from("QuotationOfferLinks")
            .select("tokenHash, quotationId, companyId, emailAddress, expiresAt, revokedAt").eq("tokenHash", tokenHash).maybeSingle();
        check(error);
        if (!link) throw new OfferError(404, "Quotation link is unavailable");
        if (link.revokedAt || Date.parse(link.expiresAt) <= Date.now()) throw new OfferError(410, "This quotation link has expired");
        const current = await company(link.companyId);
        if (current.emailAddress !== link.emailAddress) throw new OfferError(404, "Quotation link is unavailable");
        return link;
    };
    return {
        async context(token) {
            const claims = await recipient(token);
            const quote = await quotation(claims.quotationId);
            return { quotationId: quote.id, offersCloseAt: quote.offersCloseAt };
        },
        async issueLink(quotationId, companyId) {
            const [quote, recipientCompany] = await Promise.all([quotation(quotationId), company(companyId)]);
            return { url: await createQuotationOfferLink(database, quote, recipientCompany) };
        },
        async submit(offer) {
            const claims = await recipient(offer.token);
            // The RPC rechecks deadlines and stores the offer in one transaction.
            const { data, error } = await database.rpc("submit_linked_company_offer", {
                p_link_hash: claims.tokenHash,
                p_vehicle_type: offer.vehicleType,
                p_country: offer.country,
                p_postal_code: offer.postalCode,
                p_time_to_loading: offer.timeToLoading,
                p_transit_time: offer.transitTime,
                p_price: offer.price,
                p_currency: offer.currency,
                p_observations: offer.observations,
                p_submission_id: offer.submissionId || randomUUID(),
            });
            check(error);
            return data;
        },
        async history(token, offset) {
            const link = await recipient(token);
            const { data, error, count } = await database.from("Offers")
                .select("id, vehicleType, country, postalCode, timeToLoading, transitTime, price, currency, observations, createdAt", { count: "exact" })
                .eq("quotationId", link.quotationId).eq("companyId", link.companyId)
                .order("createdAt", { ascending: false }).order("id", { ascending: false })
                .range(offset, offset + 9);
            check(error);
            return { items: data ?? [], total: count ?? 0, hasMore: offset + (data?.length ?? 0) < (count ?? 0) };
        },
        async list(quotationId, offset) {
            const { data: quotation, error: quotationError } = await database.from("Quotations")
                .select("id, offersStatus, offersCloseAt").eq("id", quotationId).maybeSingle();
            check(quotationError);
            if (!quotation) throw new OfferError(404, "Quotation is unavailable");
            const { data, error, count } = await database.from("Offers")
                .select("id, quotationId, companyId, emailAddress, vehicleType, country, postalCode, timeToLoading, transitTime, price, currency, observations, createdAt, identityVerified", { count: "exact" })
                .eq("quotationId", quotationId).order("price", { ascending: true })
                .order("id", { ascending: true }).range(offset, offset + 14);
            check(error);
            const companyIds = [...new Set((data ?? []).map(offer => offer.companyId).filter(id => id != null))];
            const { data: companies, error: companiesError } = companyIds.length
                ? await database.from("Companies").select("id, name, phoneNumber, contactPerson").in("id", companyIds)
                : { data: [], error: null };
            check(companiesError);
            const companyById = new Map((companies ?? []).map(company => [company.id, company]));
            const items = (data ?? []).map(offer => ({
                ...offer,
                companyName: companyById.get(offer.companyId)?.name ?? null,
                contactPerson: companyById.get(offer.companyId)?.contactPerson ?? null,
                phoneNumber: companyById.get(offer.companyId)?.phoneNumber ?? null,
            }));
            return { quotation, items, total: count ?? 0, hasMore: offset + items.length < (count ?? 0) };
        },
        async settings(quotationId, settings) {
            const { data, error } = await database.from("Quotations").update(settings)
                .eq("id", quotationId).select("id, offersStatus, offersCloseAt").maybeSingle();
            check(error);
            if (!data) throw new OfferError(404, "Quotation is unavailable");
            return data;
        },
    };
}
