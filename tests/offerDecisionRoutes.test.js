import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
process.env.SUPABASE_URL = 'https://decision-routes.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.ACCESS_TOKEN_SECRET = 'decision-test-secret';
const { dbRouter } = await import('../endpoints/dbService.js');
const offerId = '00000000-0000-4000-8000-000000000001';

async function setup(t) {
    const calls = [];
    const realFetch = globalThis.fetch;
    let conflict = false;
    t.mock.method(globalThis, 'fetch', async (input, options) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        if (url.hostname !== 'decision-routes.example.test') return realFetch(input, options);
        if (url.pathname.endsWith('/Users')) {
            const id = Number(url.searchParams.get('id').slice(3));
            return Response.json({ id, userName: 'Dispatcher', adminRole: id === 7 });
        }
        const rpc = url.pathname.split('/').at(-1);
        calls.push({ rpc, body: JSON.parse(options.body) });
        if (rpc === 'approve_quotation_offer') {
            if (conflict) return Response.json({ code: 'PT409', message: 'This quotation already has an approved offer' }, { status: 409 });
            return Response.json({ offerId });
        }
        if (rpc === 'retry_offer_decision_emails') return Response.json(null);
        assert.equal(rpc, 'get_offer_decision_status');
        return Response.json({ offerId, price: 600, currency: 'EUR', notifications: { pending: 3 } });
    });
    const app = express(); app.use(express.json()); app.use(dbRouter);
    const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}/api/v1/internal/quotations/10092/offer-decision`;
    const headers = (id = 7, userType = 'internal') => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${jwt.sign({ id, userType }, process.env.ACCESS_TOKEN_SECRET)}` });
    return { calls, base, headers, conflict() { conflict = true; } };
}

test('only an authenticated administrator can approve or retry decision emails', async t => {
    const { calls, base, headers } = await setup(t);
    for (const suffix of ['', '/retry']) {
        assert.equal((await fetch(base + suffix, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ offerId }) })).status, 401);
        assert.equal((await fetch(base + suffix, { method: 'POST', headers: headers(8), body: JSON.stringify({ offerId }) })).status, 403);
        assert.equal((await fetch(base + suffix, { method: 'POST', headers: headers(42, 'external'), body: JSON.stringify({ offerId }) })).status, 401);
    }
    assert.equal(calls.length, 0);
    assert.equal((await fetch(base, { headers: headers(42, 'external') })).status, 401);
    assert.equal((await fetch(base, { headers: headers(8) })).status, 200);
});

test('approval accepts only the offer UUID, uses the server user identity, and returns a saved decision', async t => {
    const { calls, base, headers, conflict } = await setup(t);
    for (const body of [{ offerId: 'bad' }, { offerId, price: 1 }, { offerId, emailAddress: 'attacker@example.com' }, { offerId, approvedBy: 8 }]) {
        assert.equal((await fetch(base, { method: 'POST', headers: headers(), body: JSON.stringify(body) })).status, 400);
    }
    assert.equal(calls.length, 0);
    const response = await fetch(base, { method: 'POST', headers: headers(), body: JSON.stringify({ offerId }) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).decision.offerId, offerId);
    assert.deepEqual(calls[0], { rpc: 'approve_quotation_offer', body: { p_quotation_id: 10092, p_offer_id: offerId, p_user_id: 7 } });
    conflict();
    const duplicate = await fetch(base, { method: 'POST', headers: headers(), body: JSON.stringify({ offerId }) });
    assert.equal(duplicate.status, 409);
    assert.match((await duplicate.json()).error, /already has an approved offer/);
    assert.equal((await fetch(base + '/retry', { method: 'POST', headers: headers() })).status, 200);
    assert(calls.some(call => call.rpc === 'retry_offer_decision_emails'));
});
