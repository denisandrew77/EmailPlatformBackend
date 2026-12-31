import { parentPort, workerData } from 'node:worker_threads';
import { readSheet } from 'read-excel-file/node';
import { parseCompanyRows } from '../services/companyExcelParser.js';

try {
    let sheet;
    try { sheet = await readSheet(Buffer.from(workerData), { parseNumber: value => value, worker: false }); }
    catch { throw new Error('Upload a valid, unprotected .xlsx workbook.'); }
    const rows = parseCompanyRows(sheet);
    const invalid = rows.filter(row => row.status === 'invalid');
    if (invalid.length) throw new Error(invalid.slice(0, 5).map(row => `Row ${row.rowNumber}: ${row.message}`).join('. '));
    parentPort.postMessage({ rows: rows.map(({ rowNumber, name, emailAddress, country, fiscalCode, contactPerson, address }) => ({ rowNumber, name, emailAddress, country, fiscalCode, contactPerson, address })) });
} catch (error) {
    parentPort.postMessage({ error: error.message });
}
