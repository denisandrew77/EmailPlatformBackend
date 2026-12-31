import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { parseCompanyRows, parseCompanyExcel } from '../services/companyExcelParser.js';

test('Romanian headers, reordered columns, countries and tax identifiers map to company fields', () => {
  const rows = parseCompanyRows([[], ['CUI', 'Țară', 'Firmă', 'Email', 'Ignored'],
    ['FR001234', 'France', ' Carrier A ', ' TEST@EXAMPLE.COM ', 'extra'],
    ['000023', 'România', 'Carrier B', 'b@example.com'],
    ['123456789012345678901', 'DE', 'Carrier C', 'c@example.com']]);
  assert.deepEqual(rows[0], { rowNumber: 3, fiscalCode: 'FR001234', country: 'FR', name: 'Carrier A', emailAddress: 'test@example.com', contactPerson: '', address: '', status: 'ready', message: '' });
  assert.equal(rows[1].country, 'RO');
  assert.equal(rows[1].fiscalCode, '000023');
  assert.equal(rows[2].fiscalCode, '123456789012345678901');
  assert.equal(rows[2].country, 'DE');
});

test('optional contact person/address preserve accents and map Romanian headers in any order', () => {
  const rows = parseCompanyRows([['Adresa', 'Email', 'Persoana contact', 'Firma', 'Tara', 'CUI'],
    [' VÁSÁRHELYI ÚT 59/A 5900 OROSHÁZA ', 'name@example.com', ' László Ábel ', 'Carrier', 'Hungary', 'HU00123']]);
  assert.equal(rows[0].contactPerson, 'László Ábel');
  assert.equal(rows[0].address, 'VÁSÁRHELYI ÚT 59/A 5900 OROSHÁZA');
  assert.equal(rows[0].country, 'HU');
  assert.equal(rows[0].status, 'ready');
  const invalid = parseCompanyRows([['Email', 'Firma', 'Tara', 'CUI', 'Persoana contact', 'Adresa'],
    ['a@example.com', 'A', 'FR', '1', 'a'.repeat(256), 'b'.repeat(1001)]]);
  assert.equal(invalid[0].status, 'invalid');
  assert.match(invalid[0].message, /Contact person/);
  assert.match(invalid[0].message, /Address/);
});

test('blank rows are ignored, duplicates are case insensitive and errors retain Excel row numbers', () => {
  const rows = parseCompanyRows([['Email', 'Firma', 'Tara', 'CUI'],
    ['one@example.com', 'One', 'France', '001'], [],
    ['ONE@example.com', 'Two', 'FR', '002'], ['bad', '', 'nowhere', '']]);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].rowNumber, 4);
  assert.equal(rows[1].status, 'duplicate');
  assert.equal(rows[2].rowNumber, 5);
  assert.equal(rows[2].status, 'invalid');
  assert.match(rows[2].message, /Invalid email/);
  assert.match(rows[2].message, /country/);
});

test('rejects missing/repeated headers, empty workbooks and more than 1000 companies', () => {
  assert.throws(() => parseCompanyRows([]), /empty/);
  assert.throws(() => parseCompanyRows([['Email']]), /must contain/);
  assert.throws(() => parseCompanyRows([['Email', 'Email', 'Firma', 'Tara', 'CUI']]), /more than once/);
  assert.throws(() => parseCompanyRows([['Email', 'Firma', 'Tara', 'CUI']]), /no company rows/);
  assert.throws(() => parseCompanyRows([['Email', 'Firma', 'Tara', 'CUI'], ...Array.from({ length: 1001 }, (_, i) => [`a${i}@example.com`, 'A', 'FR', '1'])]), /at most 1000/);
});

test('corrupt and excessive files are rejected before XML parsing', async () => {
  await assert.rejects(parseCompanyExcel(Buffer.from('not Excel')), /valid/);
  await assert.rejects(parseCompanyExcel(Buffer.alloc(3 * 1024 * 1024)), /2 MB/);
});

test('falsified ZIP sizes cannot bypass the decompression limit', async () => {
  const buffer = await readFile(new URL('./fixtures/company-import-extra.xlsx', import.meta.url));
  const central = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(central >= 0);
  buffer.writeUInt32LE(0, central + 24);
  await assert.rejects(parseCompanyExcel(buffer), /invalid archive sizes/);
});

test('malformed addresses cannot enter an import', () => {
  for (const email of ['one@example.com;two', '.one@example.com', 'one@example..com', 'one@@example.com']) {
    assert.equal(parseCompanyRows([['Email', 'Firma', 'Tara', 'CUI'], [email, 'Carrier', 'FR', '1']])[0].status, 'invalid');
  }
});
