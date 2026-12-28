begin;

-- Historical quotations start expired. Only future inserts get the midnight default.
alter table public."Quotations"
    add column "offersStatus" text not null default 'open'
        check ("offersStatus" in ('open', 'closed')),
    add column "offersCloseAt" timestamptz not null default current_timestamp;
alter table public."Quotations" alter column "offersCloseAt" set default
    ((((current_timestamp at time zone 'Europe/Bucharest')::date + 1)::timestamp)
        at time zone 'Europe/Bucharest');

create table public."Offers" (
    id uuid primary key default gen_random_uuid(),
    "quotationId" integer not null references public."Quotations"(id) on delete restrict,
    "companyId" integer references public."Companies"(id) on delete set null,
    "emailAddress" text not null check (length("emailAddress") <= 254
        and "emailAddress" = lower(btrim("emailAddress"))
        and "emailAddress" ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
    "vehicleType" text not null check ("vehicleType" in (
        'Caddy', '3.5T Box', '3.5T CurtainSide', '7.5T Truck - 24T Truck'
    )),
    country text not null check (country ~ '^[A-Z]{2}$'),
    "postalCode" text not null check ("postalCode" ~ '^[0-9]{2}$'),
    "timeToLoading" numeric(6,2) not null check ("timeToLoading" between 0 and 8760),
    "transitTime" numeric(6,2) not null check ("transitTime" between 0 and 8760),
    price numeric(12,2) not null check (price > 0 and price <= 9999999999.99),
    currency text not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
    observations text not null default '' check (length(observations) <= 4000),
    "identityVerified" boolean not null default false check ("identityVerified" = false),
    "createdAt" timestamptz not null default current_timestamp
);
create index offers_quotation_created_idx on public."Offers" ("quotationId", "createdAt" desc, id desc);
create index offers_company_idx on public."Offers" ("companyId");
create index if not exists companies_offer_email_idx on public."Companies" (lower(btrim("emailAddress")));

alter table public."Offers" enable row level security;
revoke all on public."Offers" from public, anon, authenticated;
grant select, insert on public."Offers" to service_role;

-- Available only to the backend service role, never directly to anonymous clients.
-- Keep deadline/status checks and insertion atomic with respect to closing a quote.
create function public.submit_public_offer(
    p_quotation_id integer,
    p_email_address text,
    p_vehicle_type text,
    p_country text,
    p_postal_code text,
    p_time_to_loading numeric,
    p_transit_time numeric,
    p_price numeric,
    p_currency text,
    p_observations text,
    p_submission_id uuid
) returns uuid
language plpgsql security invoker set search_path = public
as $$
declare
    quotation public."Quotations"%rowtype;
    company_id integer;
    normalized_email text := lower(btrim(p_email_address));
    previous public."Offers"%rowtype;
begin
    if p_submission_id is null or p_quotation_id is null or normalized_email is null
        or p_vehicle_type is null or p_country is null or p_postal_code is null
        or p_time_to_loading is null or p_transit_time is null or p_price is null
        or p_currency is null or p_observations is null
        or p_time_to_loading <> round(p_time_to_loading, 2)
        or p_transit_time <> round(p_transit_time, 2) or p_price <> round(p_price, 2) then
        raise exception using errcode = 'PT400', message = 'Invalid offer';
    end if;

    select * into quotation from public."Quotations"
        where id = p_quotation_id for share;
    if not found then
        raise exception using errcode = 'PT404', message = 'Quotation is unavailable';
    end if;
    if quotation."offersStatus" <> 'open' or quotation."offersCloseAt" <= clock_timestamp() then
        raise exception using errcode = 'PT410', message = 'Quotation is no longer accepting offers';
    end if;

    -- Exact normalized matching: email pattern characters never act as wildcards.
    select id into company_id from public."Companies"
        where lower(btrim("emailAddress")) = normalized_email order by id limit 1;
    if not found then
        raise exception using errcode = 'PT400', message = 'Unable to submit for this quotation and email';
    end if;

    insert into public."Offers" (
        id, "quotationId", "companyId", "emailAddress", "vehicleType", country,
        "postalCode", "timeToLoading", "transitTime", price, currency, observations
    ) values (
        p_submission_id, p_quotation_id, company_id, normalized_email, p_vehicle_type,
        p_country, p_postal_code, p_time_to_loading, p_transit_time, p_price, p_currency, p_observations
    ) on conflict (id) do nothing;

    if not found then
        select * into previous from public."Offers" where id = p_submission_id;
        if previous."quotationId" is distinct from p_quotation_id
            or previous."emailAddress" is distinct from normalized_email
            or previous."vehicleType" is distinct from p_vehicle_type
            or previous.country is distinct from p_country
            or previous."postalCode" is distinct from p_postal_code
            or previous."timeToLoading" is distinct from p_time_to_loading
            or previous."transitTime" is distinct from p_transit_time
            or previous.price is distinct from p_price or previous.currency is distinct from p_currency
            or previous.observations is distinct from p_observations then
            raise exception using errcode = 'PT409', message = 'Submission ID already used';
        end if;
    end if;
    return p_submission_id;
end;
$$;

revoke all on function public.submit_public_offer(integer, text, text, text, text, numeric, numeric, numeric, text, text, uuid)
    from public, anon, authenticated;
grant execute on function public.submit_public_offer(integer, text, text, text, text, numeric, numeric, numeric, text, text, uuid)
    to service_role;

notify pgrst, 'reload schema';
commit;
