import { Worker } from 'node:worker_threads';
import { inflateRawSync } from 'node:zlib';
import { countries } from 'countries-list';

export const MAX_COMPANY_IMPORT_ROWS = 1000;
export const MAX_COMPANY_FILE_BYTES = 2 * 1024 * 1024;
const normalize = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
const countryCodes = new Map();
const romanian = new Intl.DisplayNames(['ro'], { type: 'region' });
for (const [code, country] of Object.entries(countries)) {
  for (const name of [code, country.name, country.native, romanian.of(code)]) countryCodes.set(normalize(name), code);
}
countryCodes.set('uk', 'GB');
countryCodes.set('anglia', 'GB');
const headers = { email: 'emailAddress', firma: 'name', tara: 'country', cui: 'fiscalCode', 'persoana contact': 'contactPerson', 'persoana de contact': 'contactPerson', adresa: 'address' };
const requiredFields = ['emailAddress', 'name', 'country', 'fiscalCode'];
const emailPattern = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const text = value => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

export function parseCompanyRows(sheet) {
  if (!sheet.some(row => row.some(value => value != null && String(value).trim()))) throw new Error('The worksheet is empty.');
  const fieldFor = value => Object.hasOwn(headers, normalize(value)) ? headers[normalize(value)] : null;
  let best = new Set();
  const headerIndex = sheet.findIndex(row => {
    const fields = new Set(row.map(fieldFor).filter(field => requiredFields.includes(field)));
    if (fields.size > best.size) best = fields;
    return requiredFields.every(field => fields.has(field));
  });
  if (headerIndex < 0) {
    const names = { emailAddress: 'Email', name: 'Firma', country: 'Tara', fiscalCode: 'CUI' };
    throw new Error(`Missing required columns: ${requiredFields.filter(field => !best.has(field)).map(field => names[field]).join(', ')}. The header must contain Email, Firma, Tara (or Țară), and CUI.`);
  }
  const columns = {};
  sheet[headerIndex].forEach((value, index) => {
    const field = fieldFor(value);
    if (!field) return;
    if (columns[field] !== undefined) throw new Error(`The ${text(value)} column appears more than once.`);
    columns[field] = index;
  });
  if (!requiredFields.every(field => columns[field] !== undefined)) throw new Error('The first populated row must contain Email, Firma, Tara (or Țară), and CUI.');
  const rows = [];
  const seen = new Map();
  sheet.slice(headerIndex + 1).forEach((cells, index) => {
    const values = { contactPerson: '', address: '', ...Object.fromEntries(Object.entries(columns).map(([field, column]) => [field, text(cells[column])])) };
    if (Object.values(values).every(value => !value)) return;
    const issues = [];
    values.emailAddress = values.emailAddress.toLowerCase();
    if (!emailPattern.test(values.emailAddress) || values.emailAddress.length > 254) issues.push('Invalid email');
    if (!values.name || values.name.length > 255) issues.push('Company name is required (max. 255 characters)');
    const code = countryCodes.get(normalize(values.country));
    if (!code) issues.push('Unknown or missing country');
    else values.country = code;
    if (!values.fiscalCode || values.fiscalCode.length > 64) issues.push('CUI is required (max. 64 characters)');
    if (values.contactPerson.length > 255) issues.push('Contact person must be at most 255 characters');
    if (values.address.length > 1000) issues.push('Address must be at most 1,000 characters');
    const rowNumber = headerIndex + index + 2;
    const duplicate = seen.get(values.emailAddress);
    if (!issues.length && !duplicate) seen.set(values.emailAddress, rowNumber);
    rows.push({ rowNumber, ...values, status: issues.length ? 'invalid' : duplicate ? 'duplicate' : 'ready',
      message: issues.length ? issues.join('; ') : duplicate ? `Duplicate email in row ${duplicate}` : '' });
  });
  if (!rows.length) throw new Error('The worksheet has no company rows.');
  if (rows.length > MAX_COMPANY_IMPORT_ROWS) throw new Error(`Use at most ${MAX_COMPANY_IMPORT_ROWS} populated company rows per file.`);
  return rows;
}

export function parseCompanyExcel(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return Promise.reject(new Error('Choose an Excel .xlsx file.'));
  if (buffer.length > MAX_COMPANY_FILE_BYTES) return Promise.reject(new Error('The Excel file must be 2 MB or smaller.'));
  try { checkWorkbookSize(buffer); } catch (error) { return Promise.reject(error); }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/companyExcelImportWorker.js', import.meta.url), {
      workerData: buffer, resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    let done = false;
    const finish = (error, rows) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error) reject(error); else resolve(rows);
    };
    const timer = setTimeout(() => finish(new Error('This workbook took too long to read. Try a smaller file.')), 10000);
    worker.once('message', result => finish(result.error ? new Error(result.error) : null, result.rows));
    worker.once('error', () => finish(new Error('This workbook could not be read. Try a smaller, valid .xlsx file.')));
    worker.once('exit', () => { if (!done) finish(new Error('This workbook could not be read.')); });
  });
}

// Inspect ZIP metadata before inflation; parsing also runs in a bounded worker.
export function checkWorkbookSize(buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('Upload a valid, unprotected .xlsx workbook.');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  let expanded = 0;
  if (count > 200 || count === 0 || count === 65535) throw new Error('This workbook is too complex. Use a smaller .xlsx file.');
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Upload a valid .xlsx workbook.');
    const declaredSize = buffer.readUInt32LE(offset + 24);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const local = buffer.readUInt32LE(offset + 42);
    const method = buffer.readUInt16LE(offset + 10);
    const remaining = 16 * 1024 * 1024 - expanded;
    if (declaredSize > remaining) throw new Error('This workbook expands beyond the import limit. Try a smaller file.');
    if (buffer.readUInt16LE(offset + 8) & 1 || local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) throw new Error('Upload a valid, unprotected .xlsx workbook.');
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    if (start + compressedSize > buffer.length) throw new Error('Upload a valid .xlsx workbook.');
    let bytes;
    try {
      if (method === 0) {
        if (compressedSize > remaining) throw new Error();
        bytes = buffer.subarray(start, start + compressedSize);
      } else if (method === 8) bytes = inflateRawSync(buffer.subarray(start, start + compressedSize), { maxOutputLength: Math.max(remaining, 1) });
      else throw new Error();
    } catch { throw new Error('This workbook is invalid or expands beyond the import limit.'); }
    if (bytes.length !== declaredSize || bytes.length > remaining) throw new Error('This workbook has invalid archive sizes.');
    expanded += bytes.length;
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
}
