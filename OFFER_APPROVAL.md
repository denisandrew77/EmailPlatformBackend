# Approve a carrier offer

In History, open a quotation, show its offers, and click the desired price. Administrators can review the company, email, and exact saved amount, then press **Send**. Cancel makes no changes. Approval closes the quotation and locks the selected offer; it cannot be switched or reopened through the app. A quotation that was already closed or expired can still have an existing offer approved.

The approved row is highlighted in green and stays highlighted after refreshing. Other offers remain saved. The table shows notification progress, retry controls for definite failures, and a message when delivery needs a provider-log check.

## Sending rules

- One approval email goes to the chosen company, for only the selected offer's price. Its other offers do not generate emails.
- One decline email goes to each other company that submitted offers, regardless of how many offers it made. Companies that never submitted an offer are not notified.
- Recipients are also deduplicated by normalized email. An address receiving the approval never receives a decline, even if duplicate company records share that address.
- The chosen company must still exist and its saved offer email must match its current company email. Other recipients use the email saved with their offer; the latest offer determines the address if a company has offers under different emails.
- Decision emails concern a submitted offer and are transactional; the marketing category/unsubscribe filters are not applied to these messages.
- Declines are eligible only after SMTP2GO accepts the approval email. Provider acceptance does not guarantee inbox delivery or the order recipients read their emails.

The approval, immutable quote/goods/selected-price snapshot, quotation closure, and recipient outbox are saved in one database transaction. Concurrent approvals lock the quotation. Retrying the same selection returns the existing decision; choosing another offer returns a conflict. Submissions use the same quotation lock, so no offer can slip in after approval.

## Delivery failures and duplicate prevention

The existing email worker processes the database outbox before polling its normal SQS queue. Multiple workers claim separate rows atomically. Sent rows are never eligible again. The database, not SQS ordering, enforces approval-first delivery.

Only an explicit rejection with zero accepted recipients, a configuration error before sending, or a template preparation error is marked `failed`. Administrators can retry these through **Retry failed emails**. Fix configuration/provider errors before retrying.

A timeout, malformed provider response, crash during sending, or inability to save provider confirmation can leave delivery uncertain. Such rows are held as `uncertain` rather than resent automatically. A sending claim older than five minutes is also held. If this affects the approval email, all declines remain blocked. SMTP email does not provide an end-to-end exactly-once guarantee; holding ambiguous sends avoids blind duplicates.

For an uncertain notification, inspect `OfferDecisionEmails` and SMTP2GO logs using the address, quotation subject, claim time, and provider ID when present. After positively confirming provider acceptance, an operator can mark that specific row `sent` and store its provider ID/sent time. Only after proving it was **not** accepted should an operator mark it `failed` and retry. Never reset a sent or uncertain row to pending without checking provider logs. The app deliberately has no automatic retry control for uncertain delivery.

## Deployment

1. Apply `migrations/036_offer_approval.sql` in Supabase SQL Editor after the existing migrations. It creates two RLS-protected, service-role-only tables and their functions. No emails are sent by the migration.
2. Deploy EmailApp-Backend and restart every email worker. For the embedded worker, keep the existing `RUN_EMAIL_WORKER_IN_API=true`; for a separate worker, deploy it too. Existing SMTP2GO settings are reused, with no new secret required.
3. Deploy Frontend. OffersPage requires no change: approval closes the quotation, so its existing closed-quotation screen applies.
4. Verify with a test quotation sent only to Internal / Test contacts. Approval is a final decision, so use a separate quotation for each test.

No production migration, deployment, or live email sending was performed during implementation.

## Verification and previews

Backend tests cover admin authentication, rejecting client-supplied prices/recipients, template escaping, winner-only price disclosure, provider failures, and persisting accepted sends without resending. The disposable PostgreSQL test covers concurrent approvals/claims, repeated clicks, duplicate companies/addresses, immutable price snapshots, closure, winner-first ordering, stale claims, safe retries, and anonymous/authenticated SQL access denial.

```sh
# Only use a disposable LOCAL offers_test database: this resets its public schema.
OFFER_APPROVAL_TEST_DATABASE_URL=postgres://127.0.0.1:55439/offers_test node --test tests/offerApproval.integration.test.js

# Regenerate standalone email HTML previews; this does not queue or send emails.
node scripts/render-offer-decisions.mjs
```

Previews are in `artifacts/offer-decisions/`: approved/declined HTML, desktop/mobile PNGs, and screenshots of the History confirmation and approved row. These are browser renders, not screenshots from every email client. Existing email-client rendering differences still apply.
