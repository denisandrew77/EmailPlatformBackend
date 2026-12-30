import { createHash, randomBytes } from 'node:crypto';

export const quotationOfferCodePattern = /^[A-Za-z0-9_-]{32}$/;

export function hashQuotationOfferCode(code) {
    if (!quotationOfferCodePattern.test(code)) throw new Error('Invalid private quotation code');
    return createHash('sha256').update(code).digest('hex');
}

export async function createQuotationOfferLinks(database, quotation, companies) {
    const quotationId = Number(quotation.id);
    const deadline = Date.parse(quotation.offersCloseAt);
    if (!Number.isSafeInteger(quotationId) || quotationId <= 0 || quotation.offersStatus !== 'open'
        || !Number.isFinite(deadline) || deadline <= Date.now()) {
        throw new Error('An open quotation is required');
    }
    const base = new URL(process.env.OFFER_FORM_URL || 'https://quote.byexpressautomation.com');
    if (base.protocol !== 'https:' || base.username || base.password) throw new Error('OFFER_FORM_URL must use HTTPS without credentials');
    base.search = '';
    base.hash = '';
    const expiresAt = new Date(Math.min(deadline, Date.now() + 7 * 86400000)).toISOString();
    const entries = companies.map(company => {
        const companyId = Number(company.id);
        const emailAddress = String(company.emailAddress || '').trim().toLowerCase();
        if (!Number.isSafeInteger(companyId) || companyId <= 0 || emailAddress.length > 254
            || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress)) throw new Error('A valid recipient company is required');
        const code = randomBytes(24).toString('base64url');
        const url = new URL(base);
        url.hash = code;
        return {
            url: url.toString(),
            record: { tokenHash: hashQuotationOfferCode(code), quotationId, companyId, emailAddress, expiresAt },
        };
    });
    if (entries.length) {
        const { error } = await database.from('QuotationOfferLinks').insert(entries.map(entry => entry.record));
        if (error) throw error;
    }
    return entries.map(entry => entry.url);
}

export async function createQuotationOfferLink(database, quotation, company) {
    const [url] = await createQuotationOfferLinks(database, quotation, [company]);
    return url;
}
