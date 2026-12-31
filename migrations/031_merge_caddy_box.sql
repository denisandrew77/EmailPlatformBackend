-- Run the dry-run first. Apply BEFORE deploying the new backend/frontends.
-- No emails are sent; historical quotations and offers are not rewritten.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table public."Companies", public."VehicleAvailability" in share row exclusive mode;

create schema if not exists category_merge_caddy_box;
revoke all on schema category_merge_caddy_box from public, anon, authenticated;
create table if not exists category_merge_caddy_box.state (
    singleton boolean primary key default true check (singleton),
    status text not null check (status in ('pending', 'applied', 'rolled_back')),
    applied_at timestamptz
);
insert into category_merge_caddy_box.state (status) values ('pending') on conflict do nothing;
create table if not exists category_merge_caddy_box.companies (
    id text primary key, original_three boolean, original_caddy boolean
);
create table if not exists category_merge_caddy_box.availability (
    id text primary key, original_category text not null
);
revoke all on all tables in schema category_merge_caddy_box from public, anon, authenticated;

-- Keep legacy values accepted while old clients/queued requests finish.
alter table public."VehicleAvailability" drop constraint if exists "VehicleAvailability_vehicleCategory_check";
alter table public."VehicleAvailability" add constraint "VehicleAvailability_vehicleCategory_check"
    check ("vehicleCategory" in ('Caddy', '3.5T Box', 'Caddy / 3.5T Box', '3.5T CurtainSide', '7.5T Truck - 24T Truck'));
alter table public."Offers" drop constraint if exists "Offers_vehicleType_check";
alter table public."Offers" add constraint "Offers_vehicleType_check"
    check ("vehicleType" in ('Caddy', '3.5T Box', 'Caddy / 3.5T Box', '3.5T CurtainSide', '7.5T Truck - 24T Truck'));

do $$
begin
    if (select status = 'applied' from category_merge_caddy_box.state) then return; end if;
    if (select status = 'rolled_back' from category_merge_caddy_box.state) then
        raise exception 'This merge was rolled back. Prepare a new reviewed migration before reapplying.';
    end if;
    insert into category_merge_caddy_box.companies
        select id::text, "threeTonnCategory", "caddyCategory" from public."Companies"
        where (coalesce("threeTonnCategory", false) or coalesce("caddyCategory", false))
            and ("threeTonnCategory" is distinct from true or "caddyCategory" is distinct from true);
    update public."Companies" c set "threeTonnCategory" = true, "caddyCategory" = true
        from category_merge_caddy_box.companies b where c.id::text = b.id;
    insert into category_merge_caddy_box.availability
        select id::text, "vehicleCategory" from public."VehicleAvailability"
        where status = 'active' and "expiresAt" > current_timestamp and "vehicleCategory" in ('Caddy', '3.5T Box');
    update public."VehicleAvailability" v set "vehicleCategory" = 'Caddy / 3.5T Box'
        from category_merge_caddy_box.availability b where v.id::text = b.id;
    update category_merge_caddy_box.state set status = 'applied', applied_at = current_timestamp;
end $$;

select 'companies merged' as result, count(*) from category_merge_caddy_box.companies
union all select 'active availability merged', count(*) from category_merge_caddy_box.availability;
notify pgrst, 'reload schema';
commit;
