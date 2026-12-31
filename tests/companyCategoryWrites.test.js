import assert from 'node:assert/strict';
import test from 'node:test';
import jwt from 'jsonwebtoken';
process.env.SUPABASE_URL = 'https://categories.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.ACCESS_TOKEN_SECRET = 'category-write-test-secret';
const { dbRouter } = await import('../endpoints/dbService.js');

for (const path of ['/addCompany', '/editCompany']) {
    test(`${path} synchronizes merged membership, including legacy callers and deselection`, async t => {
        const writes = [];
        t.mock.method(globalThis, 'fetch', async (input, options) => {
            const url = new URL(typeof input === 'string' ? input : input.url);
            assert.equal(url.hostname, 'categories.example.test');
            if (url.pathname.endsWith('/Users')) return Response.json({ id: 1, adminRole: true });
            assert.equal(url.pathname, '/rest/v1/Companies');
            writes.push(JSON.parse(options.body));
            return new Response(null, { status: 201 });
        });
        const handler = dbRouter.stack.find(layer => layer.route?.path === path).route.stack[0].handle;
        for (const [three, caddy, expected] of [[true, false, true], [false, true, true], [true, true, true], [false, false, false]]) {
            const response = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
            await handler({ body: {
                id: 42, name: 'Carrier', country: 'FR', fiscalCode: 'test', emailAddress: 'test@example.test',
                threeTonnCategory: three, caddyCategory: caddy, sevenTonnCategory: true,
            }, headers: { authorization: `Bearer ${jwt.sign({ id: 1 }, process.env.ACCESS_TOKEN_SECRET)}` } }, response);
            assert.equal(response.value, true);
            assert.equal(writes.at(-1).threeTonnCategory, expected);
            assert.equal(writes.at(-1).caddyCategory, expected);
            assert.equal(writes.at(-1).sevenTonnCategory, true);
            assert.equal('unsubscribed' in writes.at(-1), false);
        }
    });
}
