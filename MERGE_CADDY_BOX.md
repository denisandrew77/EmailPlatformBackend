# Merge Caddy and 3.5T Box

The new visible category is **Caddy / 3.5T Box**. Company IDs, private quotation links, unsubscribe settings, quantities, CurtainSide, and 7.5T–24T are retained. Historical quotations and offers are not rewritten; the interface groups their legacy labels for display.

## Production sequence

1. Run `scripts/merge-caddy-box-dry-run.sql` in Supabase SQL Editor. It is read-only and reports company category membership, active availability, and historical offer counts. Review the counts and retain your normal database backup.
2. Run `migrations/031_merge_caddy_box.sql` in Supabase SQL Editor. All changes and original-value backups are committed together. A failure rolls back the transaction. The script has a 5-second lock timeout and 60-second statement timeout; if it times out, retry during a quieter period.
3. Deploy **EmailApp-Backend**, then **Frontend** and **OffersPage**. The migration must precede deployment because the new availability and offer label must be accepted by the database.
4. Check a former Caddy-only and Box-only company, the combined directory filter, both availability inputs, map markers, quotation selection, and a test offer. Confirm the recipient count and unsubscribed exclusions before sending a real campaign.

Migration 031 retains both existing company boolean columns and sets both to true for members of either group. New API writes keep them synchronized. Reads and email recipient selection use their union, so old clients and unmigrated rows remain compatible. Company records are selected once, even if both flags are true. There is no email send in any migration/script.

Only active, unexpired availability rows are relabelled in the database; quantities and separate rows are preserved. Expired availability and all historical quotations/offers keep their original stored values. Old offer values remain accepted for already-open forms and idempotent retries. New forms offer only the combined category, CurtainSide, and 7.5T–24T.

## Recovery

Original assignments are saved in the private `category_merge_caddy_box` schema, inaccessible to anonymous/authenticated API roles. They contain row IDs and original category values, not email addresses or passwords. Keep this schema until the deployment is verified.

`scripts/rollback-caddy-box-merge.sql` restores only the rows migrated by 031, transactionally. If a backed-up row's categories changed afterward, it aborts without applying a partial rollback. Review those conflicts before attempting recovery. Re-running an applied migration or completed rollback is a no-op; reapplying a previously rolled-back merge requires a new reviewed migration.

This is a **data rollback**, not an automatic application downgrade. New offers and availability created with the combined label are retained, and database compatibility constraints are kept. Once those records exist, do not roll back to application code that rejects the combined label without a separate conversion plan: a newly combined category cannot reveal which original category it would have belonged to.

## Verification

Backend tests cover category selection and preserved subscription filters. Public form browser tests submit the combined value. The PostgreSQL migration test exercises dry-run immutability, original backups, preserved historical data and quantities, merged-value constraints, repeated runs, protected backups, conflict detection, and exact restoration:

```sh
CATEGORY_MERGE_TEST_DATABASE_URL=postgres://127.0.0.1:55439/offers_test node --test tests/categoryMerge.integration.test.js
```

This command resets only a disposable local database named `offers_test`. Never point it at production.
