import { OfferError } from './service.js';

function check(error) {
    if (!error) return;
    if (error.code === 'PT404') throw new OfferError(404, error.message);
    if (error.code === 'PT409') throw new OfferError(409, error.message);
    if (error.code === 'PT400') throw new OfferError(400, error.message);
    throw error;
}

export function createOfferDecisionService(database) {
    const status = async quotationId => {
        const { data, error } = await database.rpc('get_offer_decision_status', { p_quotation_id: quotationId });
        check(error);
        return data;
    };
    return {
        status,
        async approve(quotationId, offerId, userId) {
            const { error } = await database.rpc('approve_quotation_offer', {
                p_quotation_id: quotationId, p_offer_id: offerId, p_user_id: userId,
            });
            check(error);
            return status(quotationId);
        },
        async retry(quotationId) {
            const { error } = await database.rpc('retry_offer_decision_emails', { p_quotation_id: quotationId });
            check(error);
            return status(quotationId);
        },
    };
}
