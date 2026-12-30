import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';

process.env.SUPABASE_URL = 'https://history.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.ACCESS_TOKEN_SECRET = 'history-test-secret';
const { dbRouter } = await import('../endpoints/dbService.js');

async function setup(t, count = 31) {
    const calls = [];
    const rows = Array.from({ length: count }, (_, i) => ({
        id: 10100 - i, userId: 7, senderCity: 'Paris', receiverCity: 'Berlin',
        senderPostalCode: '01', receiverPostalCode: '12', offersStatus: 'open',
    }));
    const realFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (input, options) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        if (url.hostname !== 'history.example.test') return realFetch(input, options);
        const table = url.pathname.split('/').at(-1);
        if (table === 'Users' && url.searchParams.has('id') && url.searchParams.get('id').startsWith('eq.')) {
            return Response.json({ id: 7, userName: 'Dispatcher', adminRole: false });
        }
        calls.push({ table, params: url.searchParams });
        if (table === 'Quotations') {
            const before = Number(url.searchParams.get('id')?.replace('lt.', '') || Infinity);
            return Response.json(rows.filter(row => row.id < before).slice(0, Number(url.searchParams.get('limit'))));
        }
        if (table === 'Goods') return Response.json([{ quotationNumber: 10100, goodsType: 'Pallet', goodsNumber: 1 }]);
        if (table === 'Users') return Response.json([{ id: 7, userName: 'Dispatcher' }]);
        throw new Error(`Unexpected table ${table}`);
    });
    const app = express();
    app.use(dbRouter);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { Authorization: `Bearer ${jwt.sign({ id: 7, userType: 'internal' }, process.env.ACCESS_TOKEN_SECRET)}` };
    return { calls, base, headers, get: query => fetch(`${base}/api/v1/internal/quotations${query || ''}`, { headers }) };
}

test('history returns 15 newest quotations and scopes related queries to that page', async t => {
    const { get, calls } = await setup(t);
    const first = await (await get()).json();
    assert.equal(first.items.length, 15);
    assert.deepEqual(first.items.map(row => row.id), Array.from({ length: 15 }, (_, i) => 10100 - i));
    assert.equal(first.hasMore, true);
    assert.equal(first.nextBefore, 10086);
    assert.equal(first.items[0].goods[0].type, 'Pallet');
    assert.equal(first.items[0].userName, 'Dispatcher');
    assert.equal(calls[0].params.get('limit'), '16');
    assert.equal(calls[0].params.get('order'), 'id.desc');
    assert.equal(calls[1].params.get('quotationNumber'), `in.(${first.items.map(row => row.id).join(',')})`);
    assert.equal(calls[2].params.get('id'), 'in.(7)');
    const second = await (await get(`?before=${first.nextBefore}`)).json();
    assert.equal(second.items.length, 15);
    assert.equal(second.items[0].id, 10085);
    const last = await (await get(`?before=${second.nextBefore}`)).json();
    assert.equal(last.items.length, 1);
    assert.equal(last.hasMore, false);
    assert.equal(last.nextBefore, null);
    assert.equal(new Set([...first.items, ...second.items, ...last.items].map(row => row.id)).size, 31);
});

test('empty history avoids goods and user list queries', async t => {
    const { get, calls } = await setup(t, 0);
    assert.deepEqual(await (await get()).json(), { items: [], hasMore: false, nextBefore: null });
    assert.deepEqual(calls.map(call => call.table), ['Quotations']);
});

test('history search is case insensitive, searches route fields and exact quotation numbers, and quotes filter values', async t => {
    const { get, calls } = await setup(t, 0);
    await get('?search=Paris');
    assert.equal(calls.at(-1).params.get('or'), '(senderCity.ilike."%Paris%",receiverCity.ilike."%Paris%",senderPostalCode.ilike."%Paris%",receiverPostalCode.ilike."%Paris%")');
    await get('?search=10092');
    assert.match(calls.at(-1).params.get('or'), /,id\.eq\.10092\)$/);
    const term = 'A,B("place")';
    await get(`?search=${encodeURIComponent(term)}`);
    assert.ok(calls.at(-1).params.get('or').includes(`senderCity.ilike.${JSON.stringify(`%${term}%`)}`));
});

test('history requires an internal session, rejects malformed filters, and removes getAll', async t => {
    const { get, calls, base } = await setup(t, 0);
    assert.equal((await fetch(`${base}/api/v1/internal/quotations`)).status, 401);
    const external = jwt.sign({ id: 7, userType: 'external' }, process.env.ACCESS_TOKEN_SECRET);
    assert.equal((await fetch(`${base}/api/v1/internal/quotations`, { headers: { Authorization: `Bearer ${external}` } })).status, 401);
    for (const query of ['?before=0', '?before=-1', '?before=abc', '?before=1&before=2', '?search=a&search=b', `?search=${'a'.repeat(101)}`]) {
        assert.equal((await get(query)).status, 400);
    }
    assert.equal((await fetch(`${base}/getAllQuotations`)).status, 404);
    assert.equal(calls.length, 0);
});
