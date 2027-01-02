import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";

const run = promisify(execFile);
const testUrl = process.env.OFFERS_TEST_DATABASE_URL;

test("public offers migration, grants, expiry, matching, and concurrent retries on PostgreSQL", { skip: !testUrl }, async () => {
    const url = new URL(testUrl);
    assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
    assert.equal(url.pathname, "/offers_test", "Only a disposable local offers_test database may be reset");
    const sql = async statement => (await run("psql", [testUrl, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", statement])).stdout.trim();
    await sql(`
        do $$ begin
            if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
            if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
            if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
        end $$;
        drop schema public cascade;
        create schema public;
        grant usage on schema public to anon, authenticated, service_role;
        create table public."Quotations" (id integer primary key);
        create table public."Companies" (id integer primary key, "emailAddress" text);
        grant select, update on public."Quotations" to service_role;
        grant select on public."Companies" to service_role;
        insert into public."Quotations" values (1);
        insert into public."Companies" values (42, 'Carrier@Example.com'), (43, 'other@example.com');
    `);
    await sql(await readFile(new URL("../migrations/026_public_quotation_offers.sql", import.meta.url), "utf8"));
    await sql(await readFile(new URL("../migrations/028_private_company_offers.sql", import.meta.url), "utf8"));
    await sql(await readFile(new URL("../migrations/029_short_quotation_offer_links.sql", import.meta.url), "utf8"));
    await sql(await readFile(new URL("../migrations/030_offer_postal_code_length.sql", import.meta.url), "utf8"));
    await sql(await readFile(new URL("../migrations/037_offer_vehicle_categories.sql", import.meta.url), "utf8"));
    assert.equal(await sql(`select "offersCloseAt" <= clock_timestamp() from "Quotations" where id = 1`), "t");
    await sql(`insert into "Quotations" (id) values (2)`);
    assert.equal(await sql(`select
        ("offersCloseAt" at time zone 'Europe/Bucharest')::time = time '00:00'
        and ("offersCloseAt" at time zone 'Europe/Bucharest')::date
            = (current_timestamp at time zone 'Europe/Bucharest')::date + 1
        from "Quotations" where id = 2`), "t");

    const offer = (id = "00000000-0000-4000-8000-000000000001", quote = 2, email = " carrier@example.com ", price = "1250.25") =>
        `set role service_role; select submit_company_offer(42, ${quote}, '${email}', 'Caddy', 'FR', '01', 1.5, 8, ${price}, 'EUR', 'Available', '${id}'::uuid)`;
    const id = "00000000-0000-4000-8000-000000000001";
    // Two transactions racing with the same submission ID still create one offer.
    assert.deepEqual(await Promise.all([sql(offer()), sql(offer())]), [id, id]);
    assert.equal(await sql(`select count(*) from "Offers"`), "1");
    assert.deepEqual(JSON.parse(await sql(`select json_build_object('companyId', "companyId", 'email', "emailAddress", 'postalCode', "postalCode", 'verified', "identityVerified") from "Offers"`)), {
        companyId: 42, email: "carrier@example.com", postalCode: "01", verified: false,
    });
    await assert.rejects(sql(offer(id, 2, "carrier@example.com", "999")), /Submission ID already used/);
    assert.equal(await sql(`select price from "Offers" where id = '${id}'`), "1250.25");
    await assert.rejects(sql(offer("00000000-0000-4000-8000-000000000002", 999)), /Quotation is unavailable/);
    await assert.rejects(sql(offer("00000000-0000-4000-8000-000000000002", 1)), /no longer accepting offers/);
    await assert.rejects(sql(offer("00000000-0000-4000-8000-000000000002", 2, "%@example.com")), /Unable to submit/);
    await assert.rejects(sql(offer("00000000-0000-4000-8000-000000000002", 2, "unknown@example.com")), /Unable to submit/);
    await assert.rejects(sql(offer("00000000-0000-4000-8000-000000000002", 2, "carrier@example.com", "1.234")), /Invalid offer/);
    await sql(`update "Quotations" set "offersStatus" = 'closed' where id = 2`);
    await assert.rejects(sql(offer("00000000-0000-4000-8000-000000000002")), /no longer accepting offers/);
    assert.equal(await sql(`select count(*) from "Offers"`), "1");
    for (const role of ["anon", "authenticated"]) {
        await assert.rejects(sql(`set role ${role}; select * from "Offers"`), /permission denied/);
        await assert.rejects(sql(offer().replace("set role service_role", `set role ${role}`)), /permission denied/);
    }
    await assert.rejects(sql(`set role service_role; update "Offers" set "identityVerified" = true`), /permission denied/);
    // Distinct submissions may create multiple offers; retrying the same UUID stays idempotent.
    await sql(`update "Quotations" set "offersStatus" = 'open' where id = 2`);
    const secondId = "00000000-0000-4000-8000-000000000003";
    assert.equal(await sql(offer(secondId, 2, "carrier@example.com", "1500")), secondId);
    assert.equal(await sql(offer(secondId, 2, "carrier@example.com", "1500")), secondId);
    assert.equal(await sql(`select count(*) from "Offers" where "quotationId" = 2`), "2");
    await sql(`insert into "Quotations" (id) values (3)`);
    await Promise.all([
        sql(offer("00000000-0000-4000-8000-000000000004", 3)),
        sql(offer("00000000-0000-4000-8000-000000000005", 3)),
    ]);
    assert.equal(await sql(`select count(*) from "Offers" where "quotationId" = 3`), "2");
    await sql(offer('00000000-0000-4000-8000-000000000020', 3).replace("'FR', '01'", "'FR', '01ABCD'"));
    assert.equal(await sql(`select "postalCode" from "Offers" where id = '00000000-0000-4000-8000-000000000020'`), '01ABCD');
    for (const postalCode of ['1', '1234567']) {
        await assert.rejects(sql(offer('00000000-0000-4000-8000-000000000021', 3).replace("'FR', '01'", `'FR', '${postalCode}'`)), /postalCode_check/);
    }
    // Two company records can share an email: the signed company ID still determines ownership.
    await sql(`insert into "Companies" values (44, 'carrier@example.com')`);
    const anotherCompanyOffer = offer("00000000-0000-4000-8000-000000000006", 3).replace('submit_company_offer(42,', 'submit_company_offer(44,');
    await sql(anotherCompanyOffer);
    assert.equal(await sql(`select "companyId" from "Offers" where id = '00000000-0000-4000-8000-000000000006'`), "44");
    await assert.rejects(sql(anotherCompanyOffer.replace('submit_company_offer(44,', 'submit_company_offer(42,')), /Submission ID already used/);
    await assert.rejects(sql(offer("00000000-0000-4000-8000-000000000007", 3).replace('submit_company_offer(42,', 'submit_company_offer(43,')), /Unable to submit/);
    const linkHash = 'a'.repeat(64);
    await sql(`insert into "QuotationOfferLinks" ("tokenHash", "quotationId", "companyId", "emailAddress", "expiresAt")
        values ('${linkHash}', 3, 44, 'carrier@example.com', now() + interval '1 day')`);
    const linked = (id) => `set role service_role; select submit_linked_company_offer('${linkHash}', 'Caddy', 'FR', '01', 1, 8, 100, 'EUR', '', '${id}'::uuid)`;
    for (const [index, vehicle] of ['Caddy', '3.5 T - Box', '3.5 T - Curtain', '7.5 T Truck', '10 T Truck', '12 T Truck', '15 T Truck', '18 T Truck', '24 T Truck'].entries()) {
        const vehicleId = `00000000-0000-4000-8000-0000000000${30 + index}`;
        await sql(linked(vehicleId).replace("'Caddy'", `'${vehicle}'`));
        assert.equal(await sql(`select "vehicleType" from "Offers" where id='${vehicleId}'`), vehicle);
    }
    await assert.rejects(sql(linked('00000000-0000-4000-8000-000000000039').replace("'Caddy'", "'20 T Truck'")), /vehicleType_check/);
    const linkedId = '00000000-0000-4000-8000-000000000010';
    assert.equal(await sql(linked(linkedId)), linkedId);
    assert.equal(await sql(linked(linkedId)), linkedId);
    assert.equal(await sql(`select "companyId" from "Offers" where id = '${linkedId}'`), '44');
    await sql(linked('00000000-0000-4000-8000-000000000011'));
    await sql(`update "Quotations" set "offersStatus" = 'closed' where id = 3`);
    await assert.rejects(sql(linked('00000000-0000-4000-8000-000000000012')), /no longer accepting offers/);
    await sql(`update "Quotations" set "offersStatus" = 'open' where id = 3;
        update "QuotationOfferLinks" set "revokedAt" = now() where "tokenHash" = '${linkHash}'`);
    await assert.rejects(sql(linked('00000000-0000-4000-8000-000000000012')), /expired/);
    await sql(`update "QuotationOfferLinks" set "revokedAt" = null, "expiresAt" = now() - interval '1 second' where "tokenHash" = '${linkHash}'`);
    await assert.rejects(sql(linked('00000000-0000-4000-8000-000000000012')), /expired/);
    await assert.rejects(sql(linked(linkedId).replace(linkHash, 'b'.repeat(64))), /unavailable/);
    for (const role of ['anon', 'authenticated']) {
        await assert.rejects(sql(`set role ${role}; select * from "QuotationOfferLinks"`), /permission denied/);
        await assert.rejects(sql(linked(linkedId).replace('set role service_role', `set role ${role}`)), /permission denied/);
    }
    await sql(`delete from "Companies" where id = 42`);
    assert.equal(await sql(`select "companyId" is null and "emailAddress" = 'carrier@example.com' from "Offers" where id = '${id}'`), "t");
    await assert.rejects(sql(`delete from "Quotations" where id = 2`), /foreign key constraint/);
});
