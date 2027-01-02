import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createCompanyImportRouter } from '../endpoints/companyImport.js';

async function setup(t, options = {}) {
    const calls = [];
    const app = express();
    app.use('/import', createCompanyImportRouter({
        database: { async rpc(name, args) { calls.push({ name, args }); return { data: { createdCount: 1, existingCount: 0, duplicateCount: 0 }, error: null }; } },
        async requireAdmin(req, res) {
            if (!req.headers.authorization) { res.status(401).end(); return false; }
            if (req.headers.authorization !== 'admin') { res.status(403).end(); return false; }
            return true;
        }, logger: { error() {} }, ...options,
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}/import/upload`;
    const post = (body, category = 'threeTonnCategory', authorization = 'admin') => fetch(`${base}?category=${category}`, {
        method: 'POST', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ...(authorization ? { Authorization: authorization } : {}) }, body,
    });
    return { calls, post };
}

test('upload authenticates first and rejects missing/invalid categories and excessive files before parsing', async t => {
    let parses = 0;
    const { calls, post } = await setup(t, { parseWorkbook() { parses++; return []; } });
    assert.equal((await post('file', 'threeTonnCategory', '')).status, 401);
    assert.equal((await post('file', 'threeTonnCategory', 'employee')).status, 403);
    for (const category of ['', 'password', 'threeTonnCategory&category=sevenTonnCategory']) assert.equal((await post('file', category)).status, 400);
    assert.equal((await post(Buffer.alloc(3 * 1024 * 1024))).status, 413);
    assert.equal(calls.length, 0);
    assert.equal(parses, 0);
});

test('a parsed workbook is sent to the category-specific atomic function without trusting extra fields', async t => {
    const rows = [{ rowNumber: 2, name: 'Carrier', emailAddress: 'c@example.com', country: 'FR', fiscalCode: '001', contactPerson: 'Contact', address: 'Street' }];
    const { post, calls } = await setup(t, { parseWorkbook: async () => rows });
    for (const category of ['threeTonnCategory', 'sevenTonnCategory', 'none', 'internalTestCategory']) {
        assert.equal((await post(Buffer.from('fixture'), category)).status, 200);
        assert.deepEqual(calls.at(-1), { name: 'import_companies_from_excel_category', args: { p_rows: rows, p_category: category } });
    }
});

test('parser errors prevent all writes and report missing required columns', async t => {
    const { post, calls } = await setup(t, { parseWorkbook: async () => { throw new Error('Missing required columns: Tara, CUI'); } });
    const response = await post(Buffer.from('fixture'));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Missing required columns: Tara, CUI/);
    assert.equal(calls.length, 0);
});

test('a second simultaneous upload is rejected until the current import finishes', async t => {
    let release;
    let started;
    const parsing = new Promise(resolve => { started = resolve; });
    const { post, calls } = await setup(t, { parseWorkbook: async () => {
        started();
        await new Promise(resolve => { release = resolve; });
        return [];
    } });
    const first = post(Buffer.from('fixture'));
    await parsing;
    try { assert.equal((await post(Buffer.from('fixture'))).status, 503); }
    finally { release(); }
    assert.equal((await first).status, 200);
    assert.equal(calls.length, 1);
});

test('real server-side XLSX upload finds reordered columns, ignores extras and rejects incomplete workbooks without writes', async t => {
    const { post, calls } = await setup(t);
    const valid = await readFile(new URL('./fixtures/company-import-extra.xlsx', import.meta.url));
    assert.equal((await post(valid, 'sevenTonnCategory')).status, 200);
    assert.deepEqual(calls[0].args, { p_category: 'sevenTonnCategory', p_rows: [{ rowNumber: 3,
        fiscalCode: '000123', emailAddress: 'new@example.com', name: 'Carrier', country: 'HU', contactPerson: 'László Ábel', address: 'ÚT 47' }] });
    for (const [file, message] of [['company-import-missing.xlsx', /Missing required columns: Tara, CUI/], ['company-import-invalid.xlsx', /Row 2: Invalid email/]]) {
        const response = await post(await readFile(new URL(`./fixtures/${file}`, import.meta.url)));
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, message);
    }
    assert.equal(calls.length, 1);
});
