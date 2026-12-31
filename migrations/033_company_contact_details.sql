-- Optional contact person/address, import support, and a compatible richer directory RPC.
-- Apply after 032. Existing records and the old directory function are preserved.
begin;
alter table public."Companies"
    add column if not exists "contactPerson" text not null default '' check (char_length("contactPerson") <= 255),
    add column if not exists address text not null default '' check (char_length(address) <= 1000);

create or replace function public.get_company_directory_details(
    p_search text,
    p_three_tonn boolean,
    p_seven_tonn boolean,
    p_caddy boolean,
    p_limit integer,
    p_offset integer,
    p_none boolean
)
returns table (
    id bigint,
    name text,
    country text,
    "fiscalCode" text,
    "emailAddress" text,
    created_at timestamptz,
    "threeTonnCategory" boolean,
    "sevenTonnCategory" boolean,
    "caddyCategory" boolean,
    unsubscribed boolean,
    "phoneNumber" text,
    "contactPerson" text,
    address text,
    "recordType" text,
    "rowKey" text,
    total_count bigint
)
language sql
stable
security invoker
set search_path = public
as $$
    with filtered as (
        select
            c.id::bigint as id,
            coalesce(c.name, '')::text as name,
            coalesce(c.country, '')::text as country,
            coalesce(c."fiscalCode", '')::text as "fiscalCode",
            coalesce(c."emailAddress", '')::text as "emailAddress",
            c.created_at::timestamptz as created_at,
            coalesce(c."threeTonnCategory", false) as "threeTonnCategory",
            coalesce(c."sevenTonnCategory", false) as "sevenTonnCategory",
            coalesce(c."caddyCategory", false) as "caddyCategory",
            c.unsubscribed,
            coalesce(c."phoneNumber", '')::text as "phoneNumber",
            coalesce(c."contactPerson", '')::text as "contactPerson",
            coalesce(c.address, '')::text as address,
            'company'::text as "recordType",
            ('company-' || c.id)::text as "rowKey"
        from public."Companies" c
        where (
            nullif(trim(p_search), '') is null
            or concat_ws(
                ' ', c.id::text, c.name, c.country, c."fiscalCode",
                c."emailAddress", coalesce(c."phoneNumber", ''), c."contactPerson", c.address
            ) ilike ('%' || trim(p_search) || '%')
        )
        and (
            (not p_three_tonn and not p_seven_tonn and not p_caddy and not p_none)
            or (p_three_tonn and coalesce(c."threeTonnCategory", false))
            or (p_seven_tonn and coalesce(c."sevenTonnCategory", false))
            or (p_caddy and coalesce(c."caddyCategory", false))
            or (p_none and not coalesce(c."threeTonnCategory", false)
                and not coalesce(c."sevenTonnCategory", false)
                and not coalesce(c."caddyCategory", false))
        )
    )
    select
        f.id, f.name, f.country, f."fiscalCode", f."emailAddress", f.created_at,
        f."threeTonnCategory", f."sevenTonnCategory", f."caddyCategory",
        f.unsubscribed, f."phoneNumber", f."contactPerson", f.address, f."recordType", f."rowKey",
        count(*) over() as total_count
    from filtered f
    order by lower(f.name), lower(f."emailAddress"), f.id
    limit greatest(1, least(coalesce(p_limit, 30), 30))
    offset greatest(coalesce(p_offset, 0), 0);
$$;

revoke all on function public.get_company_directory_details(text, boolean, boolean, boolean, integer, integer, boolean)
    from public, anon, authenticated;
grant execute on function public.get_company_directory_details(text, boolean, boolean, boolean, integer, integer, boolean)
    to service_role;


create or replace function public.import_companies_from_excel(p_rows jsonb, p_commit boolean default false)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
    entry jsonb;
    email text;
    company_name text;
    fiscal_code text;
    country_code text;
    source_row integer;
    contact_person text;
    company_address text;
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
            or (entry ? 'contactPerson' and jsonb_typeof(entry->'contactPerson') is distinct from 'string')
            or (entry ? 'address' and jsonb_typeof(entry->'address') is distinct from 'string')
            or jsonb_typeof(entry->'fiscalCode') is distinct from 'string' or not coalesce(entry->>'rowNumber', '') ~ '^[0-9]{1,7}$' then
            raise exception using errcode = '22023', message = 'Invalid company fields';
        end if;
        company_name := btrim(entry->>'name');
        email := lower(btrim(entry->>'emailAddress'));
        country_code := entry->>'country';
        fiscal_code := btrim(entry->>'fiscalCode');
        contact_person := btrim(coalesce(entry->>'contactPerson', ''));
        company_address := btrim(coalesce(entry->>'address', ''));
        source_row := (entry->>'rowNumber')::integer;
        if coalesce(length(company_name), 0) not between 1 and 255 or coalesce(length(email), 0) not between 3 and 254
            or email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
            or country_code !~ '^[A-Z]{2}$' or coalesce(length(fiscal_code), 0) not between 1 and 64
            or length(contact_person) > 255 or length(company_address) > 1000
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
                insert into public."Companies" (name, country, "fiscalCode", "emailAddress", "phoneNumber", password, "contactPerson", address,
                    "threeTonnCategory", "sevenTonnCategory", "caddyCategory", unsubscribed)
                values (company_name, country_code, fiscal_code, email, '', null, contact_person, company_address, false, false, false, false);
                row_status := 'created'; created_count := created_count + 1;
            else
                row_status := 'ready'; ready_count := ready_count + 1;
            end if;
        end if;
        reports := reports || jsonb_build_array(jsonb_build_object('rowNumber', source_row, 'name', company_name,
            'emailAddress', email, 'country', country_code, 'fiscalCode', fiscal_code, 'contactPerson', contact_person, 'address', company_address, 'status', row_status));
    end loop;
    return jsonb_build_object('rows', reports, 'createdCount', created_count, 'readyCount', ready_count,
        'existingCount', existing_count, 'duplicateCount', duplicate_count, 'total', jsonb_array_length(p_rows));
end $$;
revoke all on function public.import_companies_from_excel(jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_companies_from_excel(jsonb, boolean) to service_role;

notify pgrst, 'reload schema';
commit;
