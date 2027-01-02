import assert from 'node:assert/strict';
import test from 'node:test';
process.env.SUPABASE_URL = 'https://internal-category.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
process.env.ACCESS_TOKEN_SECRET = 'internal-category-test';
const { dbRouter } = await import('../endpoints/dbService.js');

test('external account registration cannot choose an internal recipient category', async t => {
    t.mock.method(globalThis, 'fetch', () => { throw new Error('No database operation should be reached'); });
    const handler = dbRouter.stack.find(layer => layer.route?.path === '/api/v1/external/register').route.stack[0].handle;
    for (const body of [{ internalTestCategory: true }, { is_test: true }]) {
        const res = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
        await handler({ body }, res);
        assert.equal(res.code, 400);
        assert.equal(res.value.error, 'Choose a carrier vehicle category.');
    }
});

test('saved internal quotations retain their recipient category in History', async t => {
    const { supabase } = await import('../SupabaseClient/supabaseClient.js');
    const calls = [];
    t.mock.method(supabase, 'from', table => ({
        select() { return this; }, order() { return this; }, limit: async () => ({ data: [{ id: 10092, userId: 1, internalTestCategory: true }], error: null }),
        async in() { return { data: [], error: null }; },
    }));
    const handler = dbRouter.stack.find(layer => layer.route?.path === '/api/v1/internal/quotations').route.stack.at(-1).handle;
    const res = { json(value) { calls.push(value); } };
    await handler({ query: {} }, res);
    assert.deepEqual(calls[0].items[0].type, ['Internal / Test']);
});
