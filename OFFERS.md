# Company-specific quotation offer links

Each offer has a UUID reference. A company can submit multiple offers to the same quotation using its private link. New offers use new submission UUIDs; retries reuse the same UUID and don't insert twice.

## Deployment

1. Apply `migrations/026_public_quotation_offers.sql` if the offers tables don't exist yet. Existing installations must not rerun 026.
2. Apply **`migrations/028_private_company_offers.sql`**. This adds the company-bound submission function and retains all existing offers. It does not impose a one-offer limit.
3. Generate a dedicated random signing key, for example with `openssl rand -hex 32`, and set it as `QUOTE_LINK_SECRET` on the Render API service. All API instances issuing or verifying these links need the same value. Keep it private; do not put it in `VITE_` variables or Git. It is separate from the account-login JWT key. Rotating it invalidates issued links.
4. Set `OFFER_FORM_URL=https://quote.byexpressautomation.com` on the API and email worker, or use that default. An HTTPS origin without credentials is required.
5. Deploy the backend API, email worker template, OffersPage and main frontend together. Old `?quote=...&email=...` links are intentionally no longer accepted by the form or public API. Old quotation jobs without a private URL omit the button; they cannot produce an unsigned fallback.

No production deployment, environment-key configuration, email send or database migration is performed by the source changes themselves.

## Link issuance and email delivery

The authenticated quotation campaign fetches its saved, open quotation, signs a separate link for each recipient company, and puts that URL in the queued template data. The quotation email renders the light-blue Make an offer button beside the introduction, plus a plain-text alternative. It stays out of the navy logo header. The worker renders only the supplied private link.

Authorized administrators can also issue a link through:

```
POST /api/v1/internal/quotations/10092/offer-links
Authorization: Bearer <normal-admin-token>
Content-Type: application/json

{"companyId":42}
```

The response contains `{"url":"https://quote.byexpressautomation.com/#token=..."}`. The signed JWT is bound to the company ID, its normalized email at issuance, quotation ID, purpose, issuer and audience. It uses HS256 with the dedicated key, expires at the quotation deadline or after seven days (whichever is sooner), and contains no account-user `id` claim. Private form tokens do not authenticate to internal APIs.

The fragment isn't sent to the static host or in referrer headers. The form sends the token in JSON to the API. Tokens are bearer credentials: forwarding a private link delegates submission access. They are signed, not encrypted. Don't log tokens or share them publicly. Link possession binds attribution to the invited company but is not proof of an individual's identity; `identityVerified` remains false.

No per-link table or per-link revocation is introduced. Closing a quotation blocks all of its links. Changing the company's email or deleting the company makes its old links invalid. Reopening an unexpired quotation can make an otherwise unexpired link usable again; issue a new link if its original token has expired.

## Public form API

`POST /api/v1/public/offer-context` takes only `{"token":"..."}` and returns only `quotationId` and `offersCloseAt` after verification. Invalid/unknown links return 404, expired links and closed quotations return 410. Context requests are limited to 30 per IP per 15 minutes.

`POST /api/v1/public/offers` accepts:

```json
{
  "token":"<private-token>",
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

The API rejects client-provided quotation IDs, email addresses, company IDs and verification flags. It verifies the token and current company record, then derives the company, quotation and email for the database submission. The new RPC checks that exact company ID/email pair, not the first company with a matching email. This also handles two companies sharing an address correctly.

Country is a supported two-letter ISO code. Postal prefix is exactly two digits. Durations are nonnegative hours up to 8760. Price must be positive, up to 9,999,999,999.99. Numeric fields allow at most two decimal places. Observations are limited to 4000 characters. Currency defaults to EUR. Vehicle types match the main app. Submission IDs are optional UUIDs; the server generates one if omitted.

A confirmed submission returns **201** with `{"submitted":true,"offerId":"<uuid>"}`. The UUID remains internal and is not displayed in the form. The form provides Make another offer. No company details or other offers are publicly returned. Network retries with the same UUID and data remain idempotent while the quotation is open. Reusing an existing UUID for different company/quote/data returns 409. Multiple different UUIDs from the same company are allowed.

Public submissions remain limited to 10 per IP per 15 minutes, including invalid attempts. Limiters are per API process; use a shared store before scaling. The JSON body limit is 16 KB, and compressed input is rejected. Error messages do not expose SQL or token verification details. The current Render proxy setting is one trusted hop; recheck it if the network topology changes.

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

`GET /api/v1/internal/quotations/10092/offers?offset=0` is available only to authenticated internal staff. It returns quotation settings, 50 paginated offer records (including UUID reference and company ID), total and hasMore. Anonymous/external callers cannot read offers. The offer table and both submission RPCs have no anonymous/authenticated-role access; only the backend service role may call them.

## Testing

`npm test` covers JWT purpose/audience/expiry, tampering, company contact changes, legacy-request rejection, admin-only link issuance and closing, normal campaigns, and existing backend behavior. Tests mock delivery and never send email.

For SQL integration, set `OFFERS_TEST_DATABASE_URL` to a disposable local `offers_test` database and run `node --test tests/offers.integration.test.js`. The test resets only that named local database. It applies 026 and 028, checks exact company attribution (including shared email addresses), permissions, retries, concurrent multiple offers, deadlines and closing. No live Supabase data is used.
