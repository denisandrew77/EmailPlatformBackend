begin;
-- Company IDs come from a verified private-link token, never from public form fields.
-- Keep the existing offer UUIDs, allow multiple submissions, and enforce closing atomically.
create or replace function public.submit_company_offer(
    p_company_id integer,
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
    if p_company_id is null or p_company_id <= 0 or p_submission_id is null or p_quotation_id is null or normalized_email is null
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
        where id = p_company_id and lower(btrim("emailAddress")) = normalized_email;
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
        if previous."companyId" is distinct from p_company_id
            or previous."quotationId" is distinct from p_quotation_id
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

revoke all on function public.submit_company_offer(integer, integer, text, text, text, text, numeric, numeric, numeric, text, text, uuid)
    from public, anon, authenticated;
grant execute on function public.submit_company_offer(integer, integer, text, text, text, text, numeric, numeric, numeric, text, text, uuid)
    to service_role;

notify pgrst, 'reload schema';
commit;
