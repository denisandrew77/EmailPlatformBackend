import { randomUUID } from "node:crypto";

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
    return {
        async submit(offer) {
            // The RPC rechecks deadlines and stores the offer in one transaction.
            const { error } = await database.rpc("submit_public_offer", {
                p_quotation_id: offer.quotationId,
                p_email_address: offer.emailAddress,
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
        },
        async list(quotationId, offset) {
            const { data: quotation, error: quotationError } = await database.from("Quotations")
                .select("id, offersStatus, offersCloseAt").eq("id", quotationId).maybeSingle();
            check(quotationError);
            if (!quotation) throw new OfferError(404, "Quotation is unavailable");
            const { data, error, count } = await database.from("Offers")
                .select("id, quotationId, companyId, emailAddress, vehicleType, country, postalCode, timeToLoading, transitTime, price, currency, observations, createdAt, identityVerified", { count: "exact" })
                .eq("quotationId", quotationId).order("createdAt", { ascending: false })
                .order("id", { ascending: false }).range(offset, offset + 49);
            check(error);
            return { quotation, items: data ?? [], total: count ?? 0, hasMore: offset + (data?.length ?? 0) < (count ?? 0) };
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
