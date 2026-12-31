# Company Excel import

The main app Companies page has an **Import Excel** button immediately before **Email uncategorized**. Only administrators can use its API.

## File format

Upload an `.xlsx` workbook, up to 2 MB, with at most 1,000 populated company rows. Save older `.xls` workbooks as `.xlsx` first. Only the first worksheet is read. Its first populated row must contain the headers below, in any order. Diacritics/case/outer whitespace are ignored in headers; extra columns are ignored.

| Excel column | Database column | Required |
| --- | --- | --- |
| Email | emailAddress | Yes, valid email |
| Firma / Firmă | name | Yes, up to 255 characters |
| Tara / Țară | country | Yes, recognized country name or ISO two-letter code |
| CUI | fiscalCode | Yes, text up to 64 characters |

English, Romanian, and native country names are converted to ISO codes, for example France → FR and România → RO. CUI stays text, including prefixes and leading zeros. Format the CUI column as **Text** in Excel: digits already discarded or rounded by Excel cannot be recovered. Blank rows are ignored, and validation reports original Excel row numbers. Invalid rows block confirmation; correct the file and upload it again.

## Preview and save

The workbook is parsed in the browser. The backend receives only the four mapped fields and their Excel row numbers; it never receives the workbook or unrecognized columns.

The preview checks existing emails and shows New, Already exists, Duplicate in file, or Invalid. Only an explicit **Import companies** action saves records. The preview table loads 15 rows at a time.

New records get database-generated IDs/timestamps, blank phone numbers, null passwords (no carrier login), no categories, and unsubscribed=false. Importing does not queue or send emails.

Duplicate matching is by trimmed, case-insensitive **email address**, not company name or CUI. The first occurrence in the file wins; repeated emails and all existing records are skipped. Existing names, categories, fiscal details, passwords, and unsubscribe settings are never overwritten. Different emails with the same CUI are allowed, matching the existing contact model.

The commit rechecks duplicates under a transaction/table lock. Two imports or retries cannot create the same email twice. A failed insert rolls back the entire import. Ordinary add/edit behavior is unchanged; this feature does not impose a new global unique-email constraint on Companies.

## Deployment

1. Run `migrations/032_company_excel_import.sql` in Supabase SQL Editor. It creates a non-unique normalized-email index and a service-role-only, security-invoker RPC. Existing records are unchanged.
2. Deploy EmailApp-Backend, then Frontend (including its updated package lock and Excel reader dependency).
3. Test with a small workbook containing one new email and one existing email. Confirm the preview before saving.

No production data is imported by source changes, tests, or the migration itself.

## API and verification

- `POST /api/v1/internal/companies/import/preview`
- `POST /api/v1/internal/companies/import/commit`

Both require the normal administrator token. Body: `{ "rows": [{ "rowNumber": 2, "name": "Carrier", "emailAddress": "carrier@example.com", "country": "FR", "fiscalCode": "FR00123" }] }`. Other fields, including passwords, categories and subscription flags, are rejected. Payloads are limited to 1 MB / 1,000 rows. Responses include per-row statuses and created/ready/existing/duplicate counts.

The PostgreSQL integration test verifies preview immutability, automatic defaults, account/subscription preservation, retry safety, concurrent imports, transactional rollback, and RPC permissions:

```sh
COMPANY_IMPORT_TEST_DATABASE_URL=postgres://127.0.0.1:55439/offers_test node --test tests/companyImport.integration.test.js
```

This test resets only the disposable local database named `offers_test`. Never use production credentials or a production database for it. Frontend and API unit tests run with their existing test commands. Browser verification uses generated XLSX fixtures and mocked API calls; it sends no emails and creates no live records.
