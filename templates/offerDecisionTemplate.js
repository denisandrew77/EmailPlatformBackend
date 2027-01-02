import { buildQuotationEmail } from './quotationRequestTemplate.js';

export function buildOfferDecisionEmail(data) {
    if (!['approved', 'declined'].includes(data.outcome)) throw new Error('Invalid offer decision');
    const approved = data.outcome === 'approved';
    // Never carry private offer links into either decision email.
    const clean = { ...data, offerUrl: undefined, subject: undefined };
    let amount;
    if (approved) {
        if (!Number.isFinite(Number(data.price)) || Number(data.price) <= 0 || !/^[A-Z]{3}$/.test(data.currency)) {
            throw new Error('Invalid approved price');
        }
        amount = `${data.currency} ${new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(data.price))}`;
    }
    const intro = approved
        ? `We have accepted your offer of ${amount} for the transport below.`
        : 'Thank you for your offer. We will not be moving forward with it for this transport.';
    return buildQuotationEmail(clean, {
        subject: `${approved ? 'Offer approved' : 'Update on your offer'} — Quote ${Number(data.loadOrder)}`,
        introText: intro,
        introHtml: approved ? `We have accepted your offer of <strong style="color:#15803d;">${amount}</strong> for the transport below.` : intro,
        actionHtml: approved ? `<td class="intro-action" align="right" style="width:180px; padding-left:20px; vertical-align:middle;">
            <table role="presentation" cellspacing="0" cellpadding="0" style="margin-left:auto;"><tr><td bgcolor="#dcfce7" style="padding:16px 20px; background:#dcfce7; border:1px solid #86efac; border-radius:12px; text-align:center; color:#166534;">
                <div style="font-size:26px; line-height:30px; font-weight:700;" aria-hidden="true">&#10003;</div>
                <div style="font-size:15px; line-height:22px; font-weight:700; white-space:nowrap;">Offer approved</div>
            </td></tr></table></td>` : '',
        closingText: approved
            ? 'Thank you. We look forward to working with you.'
            : 'Thank you for your time. We hope to work with you on a future transport.',
    });
}

export function decisionTemplateData(snapshot, outcome) {
    const q = snapshot.quotation;
    const location = prefix => ({
        country: q[`${prefix}Country`], postalCode: q[`${prefix}PostalCode`], city: q[`${prefix}City`],
        date: String(q[`${prefix}Date`] ?? '').slice(0, 10), time: q[`${prefix}Time`],
    });
    return {
        outcome, loadOrder: q.id, loading: location('sender'), delivery: location('receiver'),
        goods: snapshot.goods.map(g => ({ type: g.goodsType, number: g.goodsNumber, length: g.goodsLength,
            width: g.goodsWidth, height: g.goodsHeight, weight: g.goodsWeight, stack: g.goodsStack })),
        observations: q.observations,
        ...(outcome === 'approved' ? { price: snapshot.offer.price, currency: snapshot.offer.currency } : {}),
    };
}
