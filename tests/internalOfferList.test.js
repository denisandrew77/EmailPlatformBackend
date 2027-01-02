import assert from 'node:assert/strict';
import test from 'node:test';
import { createOfferService } from '../offers/service.js';
import { createClient } from '@supabase/supabase-js';

const database = createClient('https://offers-list.example.test', 'test-key');

function mockDatabase(t, { offers = [], companies = [], failCompanies = false } = {}) {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        assert.equal(url.hostname, 'offers-list.example.test');
        const table = url.pathname.split('/').at(-1);
        calls.push({ table, params: url.searchParams });
        if (table === 'Quotations') return Response.json({ id: 10092, offersStatus: 'closed' });
        if (table === 'Companies') return failCompanies
            ? Response.json({ code: '08006', message: 'Test failure' }, { status: 500 })
            : Response.json(companies);
        assert.equal(table, 'Offers');
        assert.equal(url.searchParams.get('quotationId'), 'eq.10092');
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        assert.equal(url.searchParams.get('order'), 'price.asc,id.asc');
        const sorted = [...offers].sort((a, b) => Number(a.price) - Number(b.price) || a.id.localeCompare(b.id));
        return Response.json(sorted.slice(offset, offset + limit), { headers: { 'Content-Range': `0-14/${offers.length}` } });
    });
    return calls;
}

test('internal offers load in price order, 15 per page, with company details scoped to the page', async t => {
    const offers = Array.from({ length: 31 }, (_, i) => ({
        id: `offer-${String(i).padStart(2, '0')}`, companyId: i % 2 ? 42 : 43,
        quotationId: 10092, emailAddress: `offer-${i}@example.test`, price: String(3100 - i * 100), vehicleType: '3.5T CurtainSide',
    }));
    const calls = mockDatabase(t, { offers, companies: [
        { id: 42, name: 'Carrier A', phoneNumber: '+33123456789', contactPerson: 'Roland Nagy' },
        { id: 43, name: 'Carrier B', phoneNumber: null },
    ] });
    const service = createOfferService(database);
    const first = await service.list(10092, 0);
    assert.equal(first.items.length, 15);
    assert.deepEqual(first.items.map(offer => Number(offer.price)), Array.from({ length: 15 }, (_, i) => 100 + i * 100));
    assert.equal(first.items[1].companyName, 'Carrier A');
    assert.equal(first.items[1].phoneNumber, '+33123456789');
    assert.equal(first.items[1].contactPerson, 'Roland Nagy');
    assert.equal(first.items[1].vehicleType, '3.5T CurtainSide');
    assert.equal(first.items[0].contactPerson, null);
    assert.equal(first.items[1].emailAddress, 'offer-29@example.test');
    assert.equal(first.items[0].phoneNumber, null);
    assert.equal(first.hasMore, true);
    assert.equal(first.total, 31);
    assert.equal(first.quotation.offersStatus, 'closed');
    assert.equal(calls.find(call => call.table === 'Offers').params.get('limit'), '15');
    const companyQuery = calls.find(call => call.table === 'Companies').params;
    assert.equal(companyQuery.get('select'), 'id,name,phoneNumber,contactPerson');
    assert.equal(companyQuery.get('id'), 'in.(43,42)');
    const second = await service.list(10092, 15);
    const last = await service.list(10092, 30);
    assert.equal(second.items.length, 15);
    assert.equal(last.items.length, 1);
    assert.equal(last.hasMore, false);
    assert.equal(new Set([...first.items, ...second.items, ...last.items].map(offer => offer.id)).size, 31);
});

test('empty pages skip company lookups and deleted companies keep their offer and email', async t => {
    const calls = mockDatabase(t);
    assert.deepEqual((await createOfferService(database).list(10092, 0)).items, []);
    assert.deepEqual(calls.map(call => call.table), ['Quotations', 'Offers']);
    t.mock.restoreAll();
    mockDatabase(t, { offers: [{ id: 'offer-1', companyId: null, emailAddress: 'saved@example.test', price: 500 }] });
    const result = await createOfferService(database).list(10092, 0);
    assert.equal(result.items[0].companyName, null);
    assert.equal(result.items[0].phoneNumber, null);
    assert.equal(result.items[0].contactPerson, null);
    assert.equal(result.items[0].emailAddress, 'saved@example.test');
});

test('company lookup errors fail the page instead of returning misleading missing details', async t => {
    mockDatabase(t, { offers: [{ id: 'offer-1', companyId: 42, price: 500 }], failCompanies: true });
    await assert.rejects(createOfferService(database).list(10092, 0), error => error.code === '08006');
});
