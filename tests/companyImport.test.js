import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
import { createCompanyImportRouter } from '../endpoints/companyImport.js';

const row = { rowNumber: 2, name: 'Carrier', emailAddress: 'CARRIER@EXAMPLE.COM', country: 'FR', fiscalCode: 'FR00123' };
async function setup(t) {
    const calls = [];
    const app = express();
    app.use('/import', createCompanyImportRouter({
        database: { async rpc(name, args) { calls.push({ name, args }); return { data: { readyCount: 1 }, error: null }; } },
        async requireAdmin(req, res) {
            if (!req.headers.authorization) { res.status(401).end(); return false; }
            if (req.headers.authorization !== 'admin') { res.status(403).end(); return false; }
            return true;
        }, logger: { error() {} },
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}/import`;
    const post = (body, path = 'preview', authorization = 'admin') => fetch(`${base}/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) }, body: JSON.stringify(body),
    });
    return { calls, post };
}
test('admin-only preview and commit use the validated atomic RPC without account/category fields', async t => {
    const { calls, post } = await setup(t);
    assert.equal((await post({ rows: [row] }, 'preview', '')).status, 401);
    assert.equal((await post({ rows: [row] }, 'commit', 'employee')).status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await post({ rows: [row] })).status, 200);
    assert.equal((await post({ rows: [row] }, 'commit')).status, 200);
    assert.deepEqual(calls, [false, true].map(p_commit => ({ name: 'import_companies_from_excel', args: { p_commit, p_rows: [{ ...row, emailAddress: 'carrier@example.com' }] } })));
});
test('rejects invalid rows, privileged fields, repeated row numbers and oversized imports', async t => {
    const { calls, post } = await setup(t);
    for (const body of [ { rows: [] }, { rows: [{ ...row, password: 'override' }] },
        { rows: [{ ...row, unsubscribed: false }] }, { rows: [{ ...row, emailAddress: 'bad' }] },
        { rows: [{ ...row, country: 'invalid' }] }, { rows: [{ ...row, country: 'AA' }] },
        { rows: [{ ...row, fiscalCode: '' }] }, { rows: [row, row] },
        { rows: Array.from({ length: 1001 }, (_, i) => ({ ...row, rowNumber: i + 2 })) },
    ]) assert.equal((await post(body)).status, 400);
    assert.equal(calls.length, 0);
    assert.equal((await post({ rows: [{ ...row, name: 'x'.repeat(1100000) }] })).status, 413);
});
