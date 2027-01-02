import assert from 'node:assert/strict';
import test from 'node:test';
import { companyDetailValues } from '../services/companyDetails.js';
import jwt from 'jsonwebtoken';

process.env.SUPABASE_URL = 'https://details.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.ACCESS_TOKEN_SECRET = 'details-test-secret';
const { dbRouter } = await import('../endpoints/dbService.js');

test('company details retain accents, support explicit clearing and preserve omitted fields', () => {
    assert.deepEqual(companyDetailValues({ contactPerson: ' László Ábel ', address: ' ÚT 47. 2161 CSOMÁD ' }), { contactPerson: 'László Ábel', address: 'ÚT 47. 2161 CSOMÁD' });
    assert.deepEqual(companyDetailValues({}), {});
    assert.deepEqual(companyDetailValues({ internalTestCategory: true }), { is_test: true });
    assert.deepEqual(companyDetailValues({ internalTestCategory: false }), { is_test: false });
    assert.equal(companyDetailValues({ internalTestCategory: 'true' }), null);
    assert.deepEqual(companyDetailValues({ contactPerson: '', address: '' }), { contactPerson: '', address: '' });
    for (const body of [null, [], { contactPerson: 'a'.repeat(256) }, { address: 'a'.repeat(1001) }, { address: {} }]) assert.equal(companyDetailValues(body), null);
});

test('company add/edit store details, while legacy edits omit them instead of clearing them', async t => {
    const writes = [];
    t.mock.method(globalThis, 'fetch', async (input, options) => {
        const url = new URL(typeof input === 'string' ? input : input.url);
        assert.equal(url.hostname, 'details.example.test');
        if (url.pathname.endsWith('/Users')) return Response.json({ id: 1, adminRole: true });
        writes.push(JSON.parse(options.body));
        return new Response(null, { status: 201 });
    });
    const base = { id: 42, name: 'Carrier', emailAddress: 'test@example.com', country: 'HU', fiscalCode: 'HU123' };
    async function invoke(path, body) {
        const handler = dbRouter.stack.find(layer => layer.route?.path === path).route.stack[0].handle;
        const res = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
        await handler({ body, headers: { authorization: `Bearer ${jwt.sign({ id: 1 }, process.env.ACCESS_TOKEN_SECRET)}` } }, res);
        return res;
    }
    for (const path of ['/addCompany', '/editCompany']) {
        assert.equal((await invoke(path, { ...base, contactPerson: ' László ', address: ' ÚT 47 ' })).value, true);
        assert.equal(writes.at(-1).contactPerson, 'László');
        assert.equal(writes.at(-1).address, 'ÚT 47');
    }
    await invoke('/editCompany', base);
    assert.equal('contactPerson' in writes.at(-1), false);
    assert.equal('address' in writes.at(-1), false);
    const count = writes.length;
    assert.equal((await invoke('/addCompany', { ...base, address: 'x'.repeat(1001) })).code, 400);
    assert.equal(writes.length, count);
});
