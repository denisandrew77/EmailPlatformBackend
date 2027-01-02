# Internal / Test recipients

Internal / Test is an email recipient category, not a carrier vehicle type. It reuses `Companies.is_test`. Existing tags and carrier assignments are preserved.

Select **Internal / Test** in New Quotation to send only to tagged companies. This selection clears carrier categories; selecting a carrier category clears Internal / Test. The backend also rejects mixed selections. Unsubscribe settings still apply.

Companies supports this tag in add/edit, directory filters, and Excel import. Normal carrier campaigns and Email Uncategorized exclude tagged contacts. The email worker checks membership again before delivery, so changing a contact's tag can prevent an already queued campaign email from sending. Older company campaign jobs without the internal flag also skip tagged contacts; queue a new internal quotation through the updated app when needed.

Carrier registration, availability vehicle types, and the public offer form do not include this category. Private quotation links continue to work with the existing offer vehicle choices.

## Deployment

1. Apply migrations through `034_company_import_category.sql` first.
2. Run `migrations/035_internal_test_recipients.sql` in Supabase SQL Editor. It adds the quotation flag, ensures the company tag exists, and updates internal directory/import functions. It does not import, retag, or remove companies.
3. Deploy EmailApp-Backend, its email worker, and Frontend. OffersPage requires no changes for this feature.
4. In Companies, tag the intended test recipients; select Internal / Test when creating a quotation.

Verification covered backend tests, a disposable PostgreSQL integration test, the frontend build, and browser checks with mocked recipients and queue writes. No production migration or email sending was performed during implementation.
