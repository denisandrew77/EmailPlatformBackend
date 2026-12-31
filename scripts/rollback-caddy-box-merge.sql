-- Restore only rows changed by migration 031. Does NOT downgrade the app/schema.
-- New combined offers/availability remain valid. No historical offers are rewritten.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table public."Companies", public."VehicleAvailability" in share row exclusive mode;
do $$
begin
    if (select status = 'rolled_back' from category_merge_caddy_box.state) then return; end if;
    if not (select status = 'applied' from category_merge_caddy_box.state) then raise exception 'Merge has not been applied'; end if;
    if exists (select from public."Companies" c join category_merge_caddy_box.companies b on c.id::text = b.id
        where c."threeTonnCategory" is distinct from true or c."caddyCategory" is distinct from true)
        or exists (select from public."VehicleAvailability" v join category_merge_caddy_box.availability b on v.id::text = b.id
            where v."vehicleCategory" is distinct from 'Caddy / 3.5T Box') then
        raise exception 'Category assignments changed after the merge; rollback aborted without changing data. Review conflicts first.';
    end if;
    update public."Companies" c set "threeTonnCategory" = b.original_three, "caddyCategory" = b.original_caddy
        from category_merge_caddy_box.companies b where c.id::text = b.id;
    update public."VehicleAvailability" v set "vehicleCategory" = b.original_category
        from category_merge_caddy_box.availability b where v.id::text = b.id;
    update category_merge_caddy_box.state set status = 'rolled_back';
end $$;
commit;
