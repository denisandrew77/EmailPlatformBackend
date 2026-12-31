-- Admin-only, atomic, insert-only Excel import. No emails or accounts are created.
begin;
create index if not exists companies_import_email_normalized_idx
    on public."Companies" (lower(btrim("emailAddress")));

create or replace function public.import_companies_from_excel(p_rows jsonb, p_commit boolean default false)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
    entry jsonb;
    email text;
    company_name text;
    fiscal_code text;
    country_code text;
    source_row integer;
    seen text[] := '{}';
    row_status text;
    reports jsonb := '[]'::jsonb;
    created_count integer := 0;
    ready_count integer := 0;
    existing_count integer := 0;
    duplicate_count integer := 0;
begin
    if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 1000 or p_commit is null then
        raise exception using errcode = '22023', message = 'Invalid import rows';
    end if;
    -- Serializes inserts against other imports AND ordinary company writes.
    -- Preview takes no write lock; commit rechecks every email before inserting.
    if p_commit then lock table public."Companies" in share row exclusive mode; end if;
    for entry in select value from jsonb_array_elements(p_rows) loop
        if jsonb_typeof(entry) is distinct from 'object' or jsonb_typeof(entry->'name') is distinct from 'string'
            or jsonb_typeof(entry->'emailAddress') is distinct from 'string' or jsonb_typeof(entry->'country') is distinct from 'string'
            or jsonb_typeof(entry->'fiscalCode') is distinct from 'string' or not coalesce(entry->>'rowNumber', '') ~ '^[0-9]{1,7}$' then
            raise exception using errcode = '22023', message = 'Invalid company fields';
        end if;
        company_name := btrim(entry->>'name');
        email := lower(btrim(entry->>'emailAddress'));
        country_code := entry->>'country';
        fiscal_code := btrim(entry->>'fiscalCode');
        source_row := (entry->>'rowNumber')::integer;
        if coalesce(length(company_name), 0) not between 1 and 255 or coalesce(length(email), 0) not between 3 and 254
            or email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
            or country_code !~ '^[A-Z]{2}$' or coalesce(length(fiscal_code), 0) not between 1 and 64
            or source_row not between 2 and 1048576 then
            raise exception using errcode = '22023', message = 'Invalid company fields';
        end if;
        if email = any(seen) then
            row_status := 'duplicate'; duplicate_count := duplicate_count + 1;
        else
            seen := array_append(seen, email);
            if exists(select from public."Companies" c where lower(btrim(c."emailAddress")) = email) then
                row_status := 'existing'; existing_count := existing_count + 1;
            elsif p_commit then
                insert into public."Companies" (name, country, "fiscalCode", "emailAddress", "phoneNumber", password,
                    "threeTonnCategory", "sevenTonnCategory", "caddyCategory", unsubscribed)
                values (company_name, country_code, fiscal_code, email, '', null, false, false, false, false);
                row_status := 'created'; created_count := created_count + 1;
            else
                row_status := 'ready'; ready_count := ready_count + 1;
            end if;
        end if;
        reports := reports || jsonb_build_array(jsonb_build_object('rowNumber', source_row, 'name', company_name,
            'emailAddress', email, 'country', country_code, 'fiscalCode', fiscal_code, 'status', row_status));
    end loop;
    return jsonb_build_object('rows', reports, 'createdCount', created_count, 'readyCount', ready_count,
        'existingCount', existing_count, 'duplicateCount', duplicate_count, 'total', jsonb_array_length(p_rows));
end $$;
revoke all on function public.import_companies_from_excel(jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_companies_from_excel(jsonb, boolean) to service_role;
notify pgrst, 'reload schema';
commit;
