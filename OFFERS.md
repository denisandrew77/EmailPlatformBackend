# Public quotation offers

Apply `migrations/026_public_quotation_offers.sql` in the Supabase SQL editor before deploying the backend. The migration adds `Offers`, quotation offer settings, and a transactional service-role-only submission function.

Quotation request emails include a light blue “Make an offer” button in the navy header, plus a link in the plain-text alternative. The renderer uses the job's actual recipient and numeric load order to build `?quote=...&email=...` with URL encoding. Jobs without a valid quotation/individual recipient omit the button. The form origin defaults to `https://offer.byexpressautomation.com`; set `OFFER_FORM_URL` on the email worker to change the destination (HTTPS required), then restart/redeploy the worker. Deploy the form and apply the migration before using the links. The email in the URL is unverified contact information, not authentication.

Existing quotations start expired when the migration runs. Newly inserted quotations default to accepting offers until the next midnight in **Europe/Bucharest**, stored as a timezone-aware timestamp. Use the administrator endpoint below to reopen an existing quotation with a future deadline or to close a quotation early. A deadline alone does not reopen a manually closed quotation; set its status to `open` too.

## Public submission

`POST /api/v1/public/offers` — no login or token. Send uncompressed `application/json`:

```json
{
  "quotationId": 10092,
  "emailAddress": "carrier@example.com",
  "vehicleType": "3.5T Box",
  "country": "FR",
  "postalCode": "31",
  "timeToLoading": 1.5,
  "transitTime": 8,
  "price": "1250.00",
  "currency": "EUR",
  "observations": "Vehicle available today",
  "submissionId": "00000000-0000-4000-8000-000000000001"
}
```

- `quotationId` is the integer quotation number, not a string.
- `emailAddress` must exactly match a company email after trimming and case normalization. It is not pattern-matched. Where legacy duplicate contacts share an email, the lowest company ID is selected deterministically.
- `vehicleType`: `Caddy`, `3.5T Box`, `3.5T CurtainSide`, or `7.5T Truck - 24T Truck`, matching existing availability categories.
- `country`: two-letter ISO country code; case is normalized.
- `postalCode`: exactly two digits, kept as text to preserve a leading zero, following the reference form.
- `timeToLoading` and `transitTime`: hours, from 0 to 8760, at most two decimal places. Numbers or decimal strings are accepted.
- `price`: positive, at most two decimal places, maximum 9,999,999,999.99. A decimal string is recommended; the database uses `numeric(12,2)`.
- `currency`: supported ISO currency code; defaults to `EUR`.
- `observations`: optional, trimmed, maximum 4000 characters; defaults to empty.
- `submissionId`: optional client-generated UUID. Generate it once for an offer and reuse it for network retries. Identical retries while the quotation is open return success without inserting twice. Reusing the ID for different fields returns 409. A new ID allows another offer; one-offer-per-company is not enforced. Omitting it makes each successful request a separate offer.

Returns **201** with only `{"submitted":true}` after the database confirms acceptance. No company details, quotation details, or other offers are publicly returned. Opening a form/link does not change anything; this API has no public read endpoint.

Errors: **400** invalid input or unmatched company email (generic response), **404** unavailable quotation, **410** closed/expired quotation, **409** submission ID collision with different fields, **413** body over 16 KB, **415** unsupported compressed body, **429** rate limit, **500** unexpected backend/database failure. Error responses never include raw database messages.

The form may read `quote` and `email` from its eventual URL and submit them as `quotationId` and `emailAddress`. These are unverified contact details, not proof of identity. All stored offers have `identityVerified=false`; clients cannot override company IDs, timestamps, or verification state. The API does not modify company records or accept an offer on behalf of the team.

Public requests are limited to **10 per IP per 15 minutes**, including invalid requests. The limiter runs before JSON parsing. Its built-in store is in memory: it resets on restart and applies per API instance. Use a shared limiter store or edge-wide controls before scaling to multiple instances. `trust proxy` is configured for the current single Render proxy hop; recheck it if the deployment topology changes.

## Internal listing

`GET /api/v1/internal/quotations/10092/offers?offset=0`

Requires the existing internal-user Bearer JWT. External and anonymous users cannot read offers. Returns:

```json
{
  "quotation": { "id": 10092, "offersStatus": "open", "offersCloseAt": "2026-12-29T22:00:00Z" },
  "items": [],
  "total": 0,
  "hasMore": false
}
```

Lists 50 offers at a time, newest first. Each item includes its quotation/company IDs, submitted email and form fields, timestamp, and `identityVerified`. Company deletion retains historical offer/email data and sets `companyId` to null. A quotation with offers cannot be deleted without first handling those historical offers.

## Offer deadline/status

`PATCH /api/v1/internal/quotations/10092/offers-settings`

Requires the current database administrator role through the existing Bearer JWT flow. Examples:

```json
{ "offersStatus": "closed" }
```

```json
{ "offersStatus": "open", "offersCloseAt": "2026-12-30T00:00:00+02:00" }
```

Deadlines require an ISO timestamp with an explicit timezone and must be in the future. Both the status and deadline are checked by the database during every submission. A row lock serializes submissions against deadline/status changes, so an API precheck cannot bypass a concurrent close.

## Database permissions and tests

`Offers` has RLS enabled, no grants to `public`, `anon`, or `authenticated`, and no direct public policies. The submission RPC is executable only by `service_role`; the public HTTP endpoint calls it through the backend. This is separate from application JWT authentication. Existing service-role access to `Companies` and `Quotations` is required.

Run `npm test` for HTTP validation, authorization, rate-limit and regression tests. To exercise the SQL migration against a disposable local PostgreSQL database, set `OFFERS_TEST_DATABASE_URL` with hostname `localhost`/`127.0.0.1` and database name `offers_test`, then run `node --test tests/offers.integration.test.js`. That test **resets the public schema in that test database**; it rejects other database names/remote hosts. It checks expiry, midnight defaults, exact email matching, concurrent duplicate retries, history preservation, and database grants.
