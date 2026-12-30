import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createQuotationOfferLink, createQuotationOfferLinks, hashQuotationOfferCode } from '../offers/links.js';

const previous = { ...process.env };
afterEach(() => { process.env = { ...previous }; });
const quote = () => ({ id: 10092, offersStatus: 'open', offersCloseAt: new Date(Date.now() + 3600000).toISOString() });
const company = { id: 42, emailAddress: ' Carrier@Example.com ' };
const database = () => {
    const records = [];
    return { records, from(name) {
        assert.equal(name, 'QuotationOfferLinks');
        return { async insert(rows) { records.push(...rows); return { error: null }; } };
    } };
};

test('short private links have unique random codes and store only hashes bound to company/quote', async () => {
    delete process.env.OFFER_FORM_URL;
    delete process.env.QUOTE_LINK_SECRET;
    const db = database();
    const [first, second] = await createQuotationOfferLinks(db, quote(), [company, company]);
    assert.notEqual(first, second);
    assert.equal(new URL(first).search, '');
    const code = new URL(first).hash.slice(1);
    assert.match(code, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(db.records[0].tokenHash, hashQuotationOfferCode(code));
    assert.equal(db.records[0].companyId, 42);
    assert.equal(db.records[0].quotationId, 10092);
    assert.equal(db.records[0].emailAddress, 'carrier@example.com');
    assert.ok(Date.parse(db.records[0].expiresAt) <= Date.now() + 3600000);
    assert.ok(!JSON.stringify(db.records).includes(code));
});

test('invalid codes, closed quotations and unsafe destinations are rejected', async () => {
    delete process.env.OFFER_FORM_URL;
    for (const code of ['', 'token=abc', 'a.b.c', 'A'.repeat(31), 'A'.repeat(33)]) assert.throws(() => hashQuotationOfferCode(code));
    await assert.rejects(createQuotationOfferLink(database(), { ...quote(), offersStatus: 'closed' }, company));
    process.env.OFFER_FORM_URL = 'javascript:alert(1)';
    await assert.rejects(createQuotationOfferLink(database(), quote(), company), /HTTPS/);
});

test('link issuance fails if its database record cannot be saved', async () => {
    delete process.env.OFFER_FORM_URL;
    const db = { from() { return { async insert() { return { error: new Error('Database unavailable') }; } }; } };
    await assert.rejects(createQuotationOfferLink(db, quote(), company), /Database unavailable/);
});
