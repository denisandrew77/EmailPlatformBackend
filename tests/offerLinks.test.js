import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { createQuotationOfferLink, verifyQuotationOfferToken } from '../offers/links.js';

const previous = { ...process.env };
afterEach(() => { process.env = { ...previous }; });
const key = 'independent-test-signing-key-at-least-32-bytes';
const configure = () => { process.env.QUOTE_LINK_SECRET = key; delete process.env.OFFER_FORM_URL; };
const quote = () => ({ id: 10092, offersStatus: 'open', offersCloseAt: new Date(Date.now() + 3600000).toISOString() });
const company = { id: 42, emailAddress: ' Carrier@Example.com ' };
const tokenFrom = url => new URLSearchParams(new URL(url).hash.slice(1)).get('token');

test('links are unique, signed for the right company/quotation and absent from the query string', () => {
    configure();
    const first = createQuotationOfferLink(quote(), company);
    const second = createQuotationOfferLink(quote(), company);
    assert.notEqual(first, second);
    assert.equal(new URL(first).search, '');
    const claims = verifyQuotationOfferToken(tokenFrom(first));
    assert.equal(claims.companyId, 42);
    assert.equal(claims.quotationId, 10092);
    assert.equal(claims.emailAddress, 'carrier@example.com');
    assert.equal(claims.id, undefined);
    assert.ok(claims.exp - claims.iat <= 3600);
});

test('expired, wrong-purpose, wrong-audience and ordinary account tokens are rejected', () => {
    configure();
    for (const [payload, options] of [
        [{ purpose: 'submit-quotation-offers' }, { expiresIn: -1 }],
        [{ purpose: 'login' }, { expiresIn: 100 }],
        [{ purpose: 'submit-quotation-offers' }, { audience: 'another-service', expiresIn: 100 }],
    ]) {
        const token = jwt.sign({ quotationId: 10092, companyId: 42, emailAddress: 'carrier@example.com', ...payload }, key,
            { issuer: 'byexpress-quotation-links', audience: 'byexpress-offer-form', jwtid: 'test', ...options });
        assert.throws(() => verifyQuotationOfferToken(token));
    }
    assert.throws(() => verifyQuotationOfferToken(jwt.sign({ id: 1 }, key)));
});

test('issuing links requires a dedicated strong key, an open quote and a safe HTTPS destination', () => {
    configure();
    delete process.env.QUOTE_LINK_SECRET;
    process.env.ACCESS_TOKEN_SECRET = key;
    assert.throws(() => createQuotationOfferLink(quote(), company), /QUOTE_LINK_SECRET/);
    configure();
    assert.throws(() => createQuotationOfferLink({ ...quote(), offersStatus: 'closed' }, company));
    process.env.OFFER_FORM_URL = 'javascript:alert(1)';
    assert.throws(() => createQuotationOfferLink(quote(), company), /HTTPS/);
});
