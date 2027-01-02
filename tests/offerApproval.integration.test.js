import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
const run = promisify(execFile);
const testUrl = process.env.OFFER_APPROVAL_TEST_DATABASE_URL;

test('approval is atomic, immutable, deduplicated, ordered, and private on PostgreSQL', { skip: !testUrl }, async () => {
    const url = new URL(testUrl);
    assert(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
    assert.equal(url.pathname, '/offers_test', 'Only a disposable local database may be reset');
    const sql = async statement => (await run('psql', [testUrl, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', statement])).stdout.trim();
    await sql(`
        do $$ begin
            if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
            if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
            if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
        end $$;
        drop schema public cascade; create schema public;
        grant usage on schema public to anon, authenticated, service_role;
        create table "Quotations" (id integer primary key, "senderCountry" text, "senderCity" text, "senderDate" date, "receiverCountry" text);
        create table "Companies" (id integer primary key, "emailAddress" text);
        create table "Goods" (id integer primary key, "quotationNumber" integer, "goodsType" text);
        grant select, update on "Quotations" to service_role;
        grant select, update on "Companies" to service_role;
        grant select on "Goods" to service_role;
        insert into "Quotations" (id, "senderCountry", "senderCity", "senderDate", "receiverCountry") values
            (1, 'FR', 'Toulouse', '2027-01-05', 'ES'), (2, 'FR', 'Paris', '2027-01-06', 'DE'), (3, 'FR', 'Paris', '2027-01-06', 'DE');
        insert into "Companies" values (42, 'winner@example.com'), (43, 'other@example.com'), (44, 'third@example.com'), (45, 'other@example.com');
        insert into "Goods" values (1, 1, 'Pallets');
    `);
    for (const migration of ['026_public_quotation_offers.sql', '028_private_company_offers.sql', '029_short_quotation_offer_links.sql', '030_offer_postal_code_length.sql', '036_offer_approval.sql']) {
        await sql(await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
    }
    const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const insert = (n, company, email, price, quote = 1) => `insert into "Offers" (id, "quotationId", "companyId", "emailAddress", "vehicleType", country, "postalCode", "timeToLoading", "transitTime", price)
        values ('${id(n)}', ${quote}, ${company}, '${email}', 'Caddy', 'FR', '31', 2, 14, ${price})`;
    await sql([insert(1, 42, 'winner@example.com', 600), insert(2, 42, 'winner@example.com', 580),
        insert(3, 43, 'other@example.com', 650), insert(4, 43, 'other@example.com', 640),
        insert(5, 44, 'third@example.com', 700), insert(6, 45, 'other@example.com', 660),
        insert(7, 42, 'old-winner@example.com', 590), insert(8, 42, 'winner@example.com', 800, 3),
        insert(9, 43, 'other@example.com', 810, 3)].join(';'));
    const approve = (offer = 1, quote = 1) => `set role service_role; select approve_quotation_offer(${quote}, '${id(offer)}', 7)`;
    await assert.rejects(sql(approve(1, 2)), /Offer is unavailable/);
    await assert.rejects(sql(approve(1, 999)), /Quotation is unavailable/);
    const first = JSON.parse(await sql(approve()));
    assert.equal(first.offerId, id(1));
    await Promise.all([sql(approve()), sql(approve())]);
    await assert.rejects(sql(approve(2)), /already has an approved offer/);
    assert.equal(await sql('select count(*) from "QuotationOfferDecisions"'), '1');
    assert.equal(await sql('select count(*) from "OfferDecisionEmails"'), '3');
    assert.equal(await sql(`select "emailAddress" from "OfferDecisionEmails" where kind = 'approved'`), 'winner@example.com');
    assert.equal(await sql(`select count(*) from "OfferDecisionEmails" where "emailAddress" like '%winner%' and kind = 'declined'`), '0');
    assert.equal(await sql(`select snapshot->'offer'->>'price' from "QuotationOfferDecisions" where "quotationId"=1`), '600.00');
    assert.equal(await sql(`select snapshot->'goods'->0->>'goodsType' from "QuotationOfferDecisions"`), 'Pallets');
    assert.equal(await sql(`select "offersStatus" from "Quotations" where id = 1`), 'closed');
    await assert.rejects(sql(`set role service_role; update "Quotations" set "offersStatus"='open' where id=1`), /cannot be reopened/);
    await assert.rejects(sql(`set role service_role; select submit_company_offer(42,1,'winner@example.com','Caddy','FR','31',2,14,100,'EUR','','${id(10)}')`), /no longer accepting/);
    const status = JSON.parse(await sql('set role service_role; select get_offer_decision_status(1)'));
    assert.equal(status.price, 600);
    assert.equal(status.notifications.pending, 3);
    const claim = () => sql('set role service_role; select claim_offer_decision_email()');
    const claims = await Promise.all([claim(), claim()]);
    const winner = JSON.parse(claims.find(Boolean));
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(winner.kind, 'approved');
    assert.equal(await claim(), '', 'Declines must wait for winner acceptance');
    await sql(`update "OfferDecisionEmails" set status='uncertain' where id='${winner.id}'`);
    await sql('set role service_role; select retry_offer_decision_emails(1)');
    assert.equal(await claim(), '', 'Uncertain delivery must never be retried automatically');
    await sql(`update "OfferDecisionEmails" set status='failed' where id='${winner.id}'`);
    await sql('set role service_role; select retry_offer_decision_emails(1)');
    assert.equal(JSON.parse(await claim()).id, winner.id);
    await sql(`update "OfferDecisionEmails" set status='sent' where id='${winner.id}'`);
    const declines = (await Promise.all([claim(), claim(), claim()])).filter(Boolean).map(JSON.parse);
    assert.equal(declines.length, 2);
    assert.equal(new Set(declines.map(job => job.emailAddress)).size, 2);
    assert(declines.every(job => job.kind === 'declined'));
    assert.equal(await claim(), '');
    // Distinct approvals racing on the same quotation cannot both win.
    const raced = await Promise.allSettled([sql(approve(8, 3)), sql(approve(9, 3))]);
    assert.equal(raced.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(await sql('select count(*) from "QuotationOfferDecisions" where "quotationId"=3'), '1');
    const nextWinner = JSON.parse(await claim());
    assert.equal(nextWinner.kind, 'approved');
    await sql(`update "OfferDecisionEmails" set "claimedAt"=now()-interval '6 minutes' where id='${nextWinner.id}'`);
    assert.equal(await claim(), '', 'Crashed winner is held instead of resent; its declines remain blocked');
    assert.equal(await sql(`select status from "OfferDecisionEmails" where id='${nextWinner.id}'`), 'uncertain');
    for (const role of ['anon', 'authenticated']) {
        for (const statement of ['select * from "QuotationOfferDecisions"', 'select * from "OfferDecisionEmails"', 'select claim_offer_decision_email()', 'select get_offer_decision_status(1)', 'select retry_offer_decision_emails(1)', `select approve_quotation_offer(1,'${id(1)}',7)`]) {
            await assert.rejects(sql(`set role ${role}; ${statement}`), /permission denied/);
        }
    }
});
