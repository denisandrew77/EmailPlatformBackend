begin;

-- A quotation has one immutable approval. Notification rows are the transactional outbox.
create table public."QuotationOfferDecisions" (
    "quotationId" integer primary key references public."Quotations"(id) on delete restrict,
    "offerId" uuid not null unique references public."Offers"(id) on delete restrict,
    "companyId" integer not null,
    "approvedBy" integer not null,
    "approvedAt" timestamptz not null default clock_timestamp(),
    snapshot jsonb not null
);
create table public."OfferDecisionEmails" (
    id uuid primary key default gen_random_uuid(),
    "quotationId" integer not null references public."QuotationOfferDecisions"("quotationId") on delete restrict,
    "companyKey" text not null,
    "emailAddress" text not null,
    kind text not null check (kind in ('approved', 'declined')),
    status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'uncertain')),
    "claimedAt" timestamptz,
    "sentAt" timestamptz,
    "providerId" text,
    "lastError" text,
    unique ("quotationId", "companyKey"),
    unique ("quotationId", "emailAddress")
);
create unique index offer_decision_one_approval_email on public."OfferDecisionEmails" ("quotationId") where kind = 'approved';
create index offer_decision_pending on public."OfferDecisionEmails" (kind, "quotationId") where status = 'pending';
alter table public."QuotationOfferDecisions" enable row level security;
alter table public."OfferDecisionEmails" enable row level security;
revoke all on public."QuotationOfferDecisions", public."OfferDecisionEmails" from public, anon, authenticated;
grant select, insert on public."QuotationOfferDecisions" to service_role;
grant select, insert, update on public."OfferDecisionEmails" to service_role;

create function public.approve_quotation_offer(p_quotation_id integer, p_offer_id uuid, p_user_id integer)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
    q public."Quotations"%rowtype;
    chosen public."Offers"%rowtype;
    previous public."QuotationOfferDecisions"%rowtype;
    chosen_email text;
    load_goods jsonb;
begin
    -- Matches the quotation lock used by submissions: no offer can arrive after this snapshot.
    select * into q from public."Quotations" where id = p_quotation_id for update;
    if not found then raise exception using errcode = 'PT404', message = 'Quotation is unavailable'; end if;
    select * into previous from public."QuotationOfferDecisions" where "quotationId" = p_quotation_id;
    if found then
        if previous."offerId" <> p_offer_id then
            raise exception using errcode = 'PT409', message = 'This quotation already has an approved offer';
        end if;
        return jsonb_build_object('offerId', previous."offerId", 'approvedAt', previous."approvedAt");
    end if;
    select * into chosen from public."Offers" where id = p_offer_id and "quotationId" = p_quotation_id;
    if not found then raise exception using errcode = 'PT404', message = 'Offer is unavailable for this quotation'; end if;
    if p_user_id is null or chosen."companyId" is null then
        raise exception using errcode = 'PT400', message = 'The selected company is unavailable';
    end if;
    select lower(btrim("emailAddress")) into chosen_email from public."Companies"
        where id = chosen."companyId" and lower(btrim("emailAddress")) = chosen."emailAddress" for share;
    if not found then raise exception using errcode = 'PT400', message = 'The selected company email has changed'; end if;
    select coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb) into load_goods from public."Goods" g where g."quotationNumber" = p_quotation_id;
    insert into public."QuotationOfferDecisions" ("quotationId", "offerId", "companyId", "approvedBy", snapshot)
        values (p_quotation_id, chosen.id, chosen."companyId", p_user_id,
            jsonb_build_object('quotation', to_jsonb(q), 'goods', load_goods, 'offer', to_jsonb(chosen)));
    update public."Quotations" set "offersStatus" = 'closed' where id = p_quotation_id;
    insert into public."OfferDecisionEmails" ("quotationId", "companyKey", "emailAddress", kind)
        values (p_quotation_id, 'company:' || chosen."companyId", chosen_email, 'approved');
    -- Pick one address per company, then one company per address. The winner never receives a decline.
    insert into public."OfferDecisionEmails" ("quotationId", "companyKey", "emailAddress", kind)
        select p_quotation_id, recipient.company_key, recipient.email, 'declined'
        from (
            select distinct on (email) company_key, email from (
                select distinct on (coalesce('company:' || o."companyId", 'email:' || o."emailAddress"))
                    coalesce('company:' || o."companyId", 'email:' || o."emailAddress") as company_key,
                    o."emailAddress" as email, o."createdAt", o.id
                from public."Offers" o
                where o."quotationId" = p_quotation_id and o."companyId" is distinct from chosen."companyId"
                    and o."emailAddress" <> chosen_email
                order by coalesce('company:' || o."companyId", 'email:' || o."emailAddress"), o."createdAt" desc, o.id
            ) companies order by email, "createdAt" desc, id
        ) recipient;
    return jsonb_build_object('offerId', chosen.id);
end $$;

create function public.keep_approved_quotation_closed()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
    if new."offersStatus" <> 'closed' and exists (
        select from public."QuotationOfferDecisions" where "quotationId" = new.id
    ) then raise exception using errcode = 'PT409', message = 'An approved quotation cannot be reopened'; end if;
    return new;
end $$;
create trigger approved_quotation_stays_closed before update of "offersStatus" on public."Quotations"
    for each row execute function public.keep_approved_quotation_closed();

create function public.claim_offer_decision_email()
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
    job public."OfferDecisionEmails"%rowtype;
    snapshot_data jsonb;
begin
    -- A crashed/ambiguous send is held for review, never blindly resent.
    update public."OfferDecisionEmails" set status = 'uncertain', "lastError" = 'Delivery confirmation missing; check provider logs before any resend.'
        where status = 'sending' and "claimedAt" < clock_timestamp() - interval '5 minutes';
    select e.* into job from public."OfferDecisionEmails" e
        where e.status = 'pending' and (e.kind = 'approved' or exists (
            select from public."OfferDecisionEmails" accepted
            where accepted."quotationId" = e."quotationId" and accepted.kind = 'approved' and accepted.status = 'sent'
        )) order by (e.kind = 'approved') desc, e."quotationId", e.id
        limit 1 for update of e skip locked;
    if not found then return null; end if;
    update public."OfferDecisionEmails" set status = 'sending', "claimedAt" = clock_timestamp(), "lastError" = null where id = job.id;
    select snapshot into snapshot_data from public."QuotationOfferDecisions" where "quotationId" = job."quotationId";
    return to_jsonb(job) || jsonb_build_object('snapshot', snapshot_data);
end $$;

create function public.get_offer_decision_status(p_quotation_id integer)
returns jsonb language sql stable security invoker set search_path = public as $$
    select jsonb_build_object(
        'offerId', d."offerId", 'approvedAt', d."approvedAt",
        'price', d.snapshot->'offer'->'price', 'currency', d.snapshot->'offer'->'currency',
        'emailAddress', d.snapshot->'offer'->'emailAddress',
        'approvalEmailStatus', (select status from public."OfferDecisionEmails" where "quotationId" = p_quotation_id and kind = 'approved'),
        'notifications', (select jsonb_build_object(
            'pending', count(*) filter (where status = 'pending'), 'sending', count(*) filter (where status = 'sending'),
            'sent', count(*) filter (where status = 'sent'), 'failed', count(*) filter (where status = 'failed'),
            'uncertain', count(*) filter (where status = 'uncertain')
        ) from public."OfferDecisionEmails" where "quotationId" = p_quotation_id)
    ) from public."QuotationOfferDecisions" d where d."quotationId" = p_quotation_id;
$$;

-- Only explicit failures before provider acceptance may be retried from the app.
create function public.retry_offer_decision_emails(p_quotation_id integer)
returns void language sql security invoker set search_path = public as $$
    update public."OfferDecisionEmails" set status = 'pending', "lastError" = null
        where "quotationId" = p_quotation_id and status = 'failed';
$$;

revoke all on function public.approve_quotation_offer(integer, uuid, integer), public.claim_offer_decision_email(), public.get_offer_decision_status(integer), public.retry_offer_decision_emails(integer), public.keep_approved_quotation_closed() from public, anon, authenticated;
grant execute on function public.approve_quotation_offer(integer, uuid, integer), public.claim_offer_decision_email(), public.get_offer_decision_status(integer), public.retry_offer_decision_emails(integer), public.keep_approved_quotation_closed() to service_role;
notify pgrst, 'reload schema';
commit;
