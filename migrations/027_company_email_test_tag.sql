-- Existing companies remain live recipients. Test rows are seeded separately.
begin;
alter table public."Companies"
    add column if not exists "is_test" boolean not null default false;
create index if not exists companies_email_test_idx
    on public."Companies" ("is_test") where "is_test" = true;
commit;
