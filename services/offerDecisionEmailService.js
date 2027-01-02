import { decisionTemplateData, buildOfferDecisionEmail } from '../templates/offerDecisionTemplate.js';

// Claims are durable and exclusive. An ambiguous send is never automatically repeated.
export function createOfferDecisionEmailProcessor({ database, send, logger = console }) {
    const settle = async (id, values) => {
        let lastError;
        for (let attempt = 0; attempt < 3; attempt++) {
            const { data, error } = await database.from('OfferDecisionEmails').update(values)
                .eq('id', id).in('status', ['sending', 'uncertain']).select('id').maybeSingle();
            if (!error && data) return;
            lastError = error || new Error('Notification claim is unavailable');
        }
        // Do not resend if the provider accepted the email but recording that fact failed.
        logger.error('Offer email state could not be saved; provider review required', { notificationId: id, providerId: values.providerId });
        throw lastError;
    };
    return async () => {
        const { data: job, error } = await database.rpc('claim_offer_decision_email');
        if (error) throw error;
        if (!job) return false;
        let email;
        try {
            email = { to: job.emailAddress, ...buildOfferDecisionEmail(decisionTemplateData(job.snapshot, job.kind)) };
        } catch {
            await settle(job.id, { status: 'failed', lastError: 'Email template could not be prepared.' });
            return true;
        }
        let result;
        try {
            result = await send(email);
        } catch (error) {
            const safeToRetry = error.deliveryState === 'not_sent';
            await settle(job.id, {
                status: safeToRetry ? 'failed' : 'uncertain',
                lastError: safeToRetry ? 'Provider did not accept the email.' : 'Delivery uncertain; check provider logs before any resend.',
            });
            logger.error('Offer notification was not confirmed', { notificationId: job.id, status: safeToRetry ? 'failed' : 'uncertain' });
            return true;
        }
        await settle(job.id, { status: 'sent', sentAt: new Date().toISOString(), providerId: result?.data?.email_id ?? null, lastError: null });
        return true;
    };
}
