# Company-specific quotation offer links

Each offer has a UUID reference. A company can submit multiple offers to the same quotation using its private link. New offers use new submission UUIDs; retries reuse the same UUID and don't insert twice.

## Deployment

1. Apply `migrations/026_public_quotation_offers.sql` if the offers tables don't exist yet. Existing installations must not rerun 026.
2. Apply **`migrations/028_private_company_offers.sql`**. This adds the company-bound submission function and retains all existing offers. It does not impose a one-offer limit.
3. Apply **`migrations/029_short_quotation_offer_links.sql`** after 028. It adds the private-link table and the function that rechecks stored links while submitting. No offer data is deleted. `QUOTE_LINK_SECRET` is no longer used for this link format and can be removed after deployment.
4. Apply **`migrations/030_offer_postal_code_length.sql`** to allow postal codes of 2–6 characters. Existing two-digit values remain valid.
5. Apply **`migrations/031_merge_caddy_box.sql`** for the unified Caddy / 3.5T Box category. Read `MERGE_CADDY_BOX.md` and run the read-only preview first.
6. Set `OFFER_FORM_URL=https://quote.byexpressautomation.com` on the API and email worker, or use that default. An HTTPS origin without credentials is required.
7. Deploy the backend API, email worker template, OffersPage and main frontend together. Old `?quote=...&email=...` links and the earlier long `#token=...` signed links are no longer accepted. Issue new short links for testing. Drain old queued template jobs before upgrading the worker, or requeue them with fresh short links. Old quotation jobs without a private URL omit the button; they cannot produce an unsigned fallback.

No production deployment, environment-key configuration, email send or database migration is performed by the source changes themselves.

## Link issuance and email delivery

The authenticated quotation campaign fetches its saved, open quotation, creates and saves a separate short-code link for each recipient company, and puts that URL in the queued template data. The quotation email renders the light-blue Make an offer button beside the introduction, plus a plain-text alternative. It stays out of the navy logo header. The worker renders only the supplied private link.

Authorized administrators can also issue a link through:

```
POST /api/v1/internal/quotations/10092/offer-links
Authorization: Bearer <normal-admin-token>
Content-Type: application/json

{"companyId":42}
```

The response contains `{"url":"https://quote.byexpressautomation.com/#<private-code>"}`. The code is a random 32-character URL-safe value. Issuance saves its SHA-256 hash in `QuotationOfferLinks`, bound to the exact company ID, normalized email, quotation ID and an expiry (quotation deadline or seven days, whichever is sooner). The raw code is not stored in the database, and a database hash cannot be used as a form code. Campaign issuance saves a batch of link records before queueing the corresponding emails.

The fragment isn't sent to the static host or in referrer headers. The form sends the code in JSON to the API. Codes are bearer credentials: forwarding a private link delegates submission access. Don't log or share them publicly. Link possession binds attribution to the invited company but is not proof of an individual's identity; `identityVerified` remains false.

Links can be revoked by setting their `revokedAt` timestamp through authorized database access. Closing a quotation blocks all of its links. Changing the company's email or deleting the company makes its old links invalid. Reopening an unexpired quotation can make an otherwise unexpired, unrevoked link usable again. Expired links need to be reissued.

## Public form API

`POST /api/v1/public/offer-context` takes only `{"token":"..."}` and returns only `quotationId` and `offersCloseAt` after the stored-code, company and quotation checks. Invalid/unknown links return 404, expired links and closed quotations return 410. Context requests are limited to 30 per IP per 15 minutes.

`POST /api/v1/public/offers` accepts:

```json
{
  "token":"<32-character-private-code>",
  "vehicleType":"Caddy",
  "country":"FR",
  "postalCode":"01",
  "timeToLoading":"1.50",
  "transitTime":"8",
  "price":"1250.25",
  "currency":"EUR",
  "observations":"Available today",
  "submissionId":"00000000-0000-4000-8000-000000000001"
}
```

The API rejects client-provided quotation IDs, email addresses, company IDs and verification flags. It looks up the code hash and checks expiry/revocation and the current company, then calls the linked-submission RPC. That RPC locks and rechecks the link before delegating to the company-bound submission function, which checks that exact company ID/email pair, not the first company with a matching email. This also handles two companies sharing an address correctly.

Country is a supported two-letter ISO code. Postal code is 2–6 characters after trimming and is stored as text, preserving letters and leading zeros. Durations are nonnegative hours up to 8760. Price must be positive, up to 9,999,999,999.99. Numeric fields allow at most two decimal places. Observations are limited to 4000 characters. Currency defaults to EUR. Vehicle types match the main app. Submission IDs are optional UUIDs; the server generates one if omitted.

A confirmed submission returns **201** with `{"submitted":true,"offerId":"<uuid>"}`. The UUID remains internal and is not displayed in the form. The form provides Make another offer. The submission receipt contains no company details or other offers; the private history endpoint below returns only the authorized company/quote records. Network retries with the same UUID and data remain idempotent while the quotation is open. Reusing an existing UUID for different company/quote/data returns 409. Multiple different UUIDs from the same company are allowed.

Public submissions remain limited to 10 per IP per 15 minutes, including invalid attempts. Limiters are per API process; use a shared store before scaling. The JSON body limit is 16 KB, and compressed input is rejected. Error messages do not expose SQL or token verification details. The current Render proxy setting is one trusted hop; recheck it if the network topology changes.

## Company offer history on the success page

`POST /api/v1/public/offer-history` accepts only `{"token":"<private-code>","offset":0}`. The code must still be valid, unexpired and unrevoked, and its company email must still match. Company/quotation IDs supplied by the caller are rejected. The backend derives both from the saved private link and filters by **both company ID and quotation ID**. No other company's or quotation's offers are included, even if email addresses are shared.

The response contains `items`, `total`, and `hasMore`, with at most ten records per page, newest first. Items contain the internal UUID key, vehicle, location, durations, price/currency, observations and creation time; no company IDs, email addresses, private codes or link hashes are returned. The form hides UUIDs and combines the just-submitted offer with earlier offers in a stacked preview list inside the success card. Each preview has a blue date tile on the left showing DD.MM above HH:mm. Offer timestamps are displayed in Central European time (Europe/Budapest, CET/CEST). The preview retains the original vehicle/location/price fields. The API also retains durations and observations for internal use. Load more requests the next page.

Context and history reads share the 30-per-IP-per-15-minutes read limiter. Responses use `Cache-Control: no-store`; codes are sent in JSON, not query strings. Manually closing a quotation stops new submissions but an otherwise valid link can still read its own company's history. Expired/revoked links cannot read it. The form loads history only after confirmed submission; a failed history read never turns that submission into a failure or sends it again. A separate reload-history action retries the read. No new database migration is needed for history.

## Closing quotations and reviewing offers

The main app's History page shows Receiving offers or Offers closed. Administrators can expand a quote and click **Stop receiving offers**. The protected endpoint is:

```
PATCH /api/v1/internal/quotations/10092/offers-settings
Authorization: Bearer <normal-admin-token>
Content-Type: application/json

{"offersStatus":"closed"}
```

The database checks status/deadline in the same transaction that inserts the offer. A row lock orders an in-flight submission against closing: an offer committed before closing is retained; later submissions fail. Opening the form before a quote is closed does not bypass this check. Existing offers remain available to staff.

The same administrator endpoint can explicitly reopen a quote with `{"offersStatus":"open","offersCloseAt":"<future ISO timestamp>"}`. Newly created quotes default to closing at the next midnight in Europe/Bucharest.

`GET /api/v1/internal/quotations/10092/offers?offset=0` is available only to authenticated internal staff. It returns quotation settings, 15 paginated offer records ordered by price ascending, then UUID for stable ties (including UUID reference, company ID, saved recipient email, current company name and phone number), total and hasMore. Only companies referenced on the current page are fetched for contact details. History loads the table on demand and uses Load more for subsequent pages. Anonymous/external callers cannot read offers. The offer/link tables and all submission RPCs have no anonymous/authenticated-role access; only the backend service role may call them.

## Testing

`npm test` covers random-code issuance, hash-only storage, expiry/revocation, unknown codes, company contact changes, legacy-request rejection, admin-only link issuance and closing, normal campaigns, and existing backend behavior. Tests mock delivery and never send email.

For SQL integration, set `OFFERS_TEST_DATABASE_URL` to a disposable local `offers_test` database and run `node --test tests/offers.integration.test.js`. The test resets only that named local database. It applies 026, 028, 029 and 030, checks exact company attribution (including shared email addresses), permissions, retries, concurrent multiple offers, deadlines and closing. No live Supabase data is used.
