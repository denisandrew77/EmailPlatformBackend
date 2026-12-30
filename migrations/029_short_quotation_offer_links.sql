begin;

create table if not exists public."QuotationOfferLinks" (
    "tokenHash" text primary key check ("tokenHash" ~ '^[0-9a-f]{64}$'),
    "quotationId" integer not null references public."Quotations"(id) on delete cascade,
    "companyId" integer not null references public."Companies"(id) on delete cascade,
    "emailAddress" text not null check ("emailAddress" = lower(btrim("emailAddress"))),
    "expiresAt" timestamptz not null,
    "revokedAt" timestamptz,
    "createdAt" timestamptz not null default now()
);
create index if not exists quotation_offer_links_quote_idx on public."QuotationOfferLinks" ("quotationId");
create index if not exists quotation_offer_links_company_idx on public."QuotationOfferLinks" ("companyId");
alter table public."QuotationOfferLinks" enable row level security;
revoke all on public."QuotationOfferLinks" from public, anon, authenticated;
grant select, insert on public."QuotationOfferLinks" to service_role;
grant update ("revokedAt") on public."QuotationOfferLinks" to service_role;

create or replace function public.submit_linked_company_offer(
    p_link_hash text,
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
    offer_link public."QuotationOfferLinks"%rowtype;
begin
    select * into offer_link from public."QuotationOfferLinks"
        where "tokenHash" = p_link_hash for share;
    if not found then
        raise exception using errcode = 'PT404', message = 'Quotation link is unavailable';
    end if;
    if offer_link."revokedAt" is not null or offer_link."expiresAt" <= clock_timestamp() then
        raise exception using errcode = 'PT410', message = 'Quotation link has expired';
    end if;
    -- The company-bound function also locks/checks the quote and validates its current company/email.
    return public.submit_company_offer(
        offer_link."companyId", offer_link."quotationId", offer_link."emailAddress",
        p_vehicle_type, p_country, p_postal_code, p_time_to_loading,
        p_transit_time, p_price, p_currency, p_observations, p_submission_id
    );
end;
$$;
revoke all on function public.submit_linked_company_offer(text, text, text, text, numeric, numeric, numeric, text, text, uuid)
    from public, anon, authenticated;
grant execute on function public.submit_linked_company_offer(text, text, text, text, numeric, numeric, numeric, text, text, uuid)
    to service_role;
notify pgrst, 'reload schema';
commit;
