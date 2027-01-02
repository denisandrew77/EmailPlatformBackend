import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import express from "express";
import jwt from "jsonwebtoken";
import { publicOfferSchema } from "../offers/validation.js";
import { createPublicOffersRouter } from "../endpoints/offers.js";

process.env.SUPABASE_URL = "https://offers-auth.example.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
process.env.ACCESS_TOKEN_SECRET = "offers-test-only-secret";
const { dbRouter, normalizeVehicleCategory } = await import("../endpoints/dbService.js");
const { supabase } = await import("../SupabaseClient/supabaseClient.js");

const { hashQuotationOfferCode } = await import("../offers/links.js");
const token = 'A'.repeat(32);
const tokenHash = hashQuotationOfferCode(token);
const valid = {
    token, vehicleType: "Caddy",
    country: "fr", postalCode: "01", timeToLoading: "1.50", transitTime: 8, price: "1250.25",
    observations: "Available today", submissionId: "00000000-0000-4000-8000-000000000001",
};

test("specific offer vehicle types are accepted independently of company mailing categories", () => {
    for (const vehicleType of ['Caddy', '3.5 T - Box', '3.5 T - Curtain', '7.5 T Truck', '10 T Truck', '12 T Truck', '15 T Truck', '18 T Truck', '24 T Truck']) {
        assert.equal(publicOfferSchema.parse({ ...valid, vehicleType }).vehicleType, vehicleType);
    }
    assert.equal(publicOfferSchema.safeParse({ ...valid, vehicleType: '20 T Truck' }).success, false);
});

test("merged vehicles support new offers and preserve legacy retry payloads", () => {
    for (const vehicleType of ['Caddy / 3.5T Box', 'Caddy', '3.5T Box']) {
        assert.equal(publicOfferSchema.parse({ ...valid, vehicleType }).vehicleType, vehicleType);
        assert.equal(normalizeVehicleCategory(vehicleType), 'Caddy / 3.5T Box');
    }
    assert.equal(publicOfferSchema.safeParse({ ...valid, vehicleType: 'Internal / Test' }).success, false);
    assert.equal(normalizeVehicleCategory('3.5T'), 'Caddy / 3.5T Box');
    assert.equal(normalizeVehicleCategory('3.5T CurtainSide'), '3.5T CurtainSide');
    assert.equal(normalizeVehicleCategory('7.5T Truck - 24T Truck'), '7.5T Truck - 24T Truck');
});

async function setup(t) {
    const calls = [];
    const state = { rpcError: null, databaseError: null, offersStatus: "open", companyEmail: "carrier@example.com", linkExpires: "2099-01-01T00:00:00Z", revokedAt: null, historyRows: [] };
    t.mock.method(supabase, "rpc", async (name, args) => {
        calls.push({ name, args });
        return { data: args.p_submission_id, error: state.rpcError };
    });
    t.mock.method(supabase, "from", table => {
        const query = { table, filter: {} };
        calls.push(query);
        const builder = {
            select(columns) { if (table === "Offers") query.columns = columns; return this; },
            eq(key, value) { query.filter[key] = value; return this; },
            update(value) { query.update = value; return this; },
            async insert(value) { query.insert = value; return { error: state.databaseError }; },
            order() { return this; },
            async range(start, end) {
                query.range = [start, end];
                if (table === "Offers" && query.filter.companyId) {
                    const rows = state.historyRows.filter(row => row.quotationId === query.filter.quotationId && row.companyId === query.filter.companyId);
                    const fields = query.columns.split(',').map(field => field.trim());
                    return { data: rows.slice(start, end + 1).map(row => Object.fromEntries(fields.map(field => [field, row[field]]))), count: rows.length, error: state.databaseError };
                }
                return { data: [{ id: valid.submissionId, identityVerified: false }], count: 51, error: state.databaseError };
            },
            async maybeSingle() {
                if (table === "QuotationOfferLinks") return { data: query.filter.tokenHash === tokenHash ? {
                    tokenHash, quotationId: 10092, companyId: 42, emailAddress: 'carrier@example.com', expiresAt: state.linkExpires, revokedAt: state.revokedAt,
                } : null, error: state.databaseError };
                if (table === "Companies") return { data: { id: query.filter.id, emailAddress: state.companyEmail }, error: state.databaseError };
                if (table === "Users") return { data: { id: query.filter.id, adminRole: query.filter.id === 1 }, error: null };
                return { data: { id: query.filter.id, offersStatus: state.offersStatus, offersCloseAt: "2099-01-01T00:00:00Z", ...query.update }, error: state.databaseError };
            },
        };
        return builder;
    });
    const app = express();
    app.use(createPublicOffersRouter({ database: supabase, logger: { error() {} } }));
    app.use(express.json());
    app.use(dbRouter);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = id => ({ Authorization: `Bearer ${jwt.sign({ id, userType: "internal" }, process.env.ACCESS_TOKEN_SECRET)}` });
    const post = (body = valid, headers = {}) => fetch(`${base}/api/v1/public/offers`, {
        method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    });
    return { calls, state, base, post, auth };
}

test("public form normalizes input, defaults EUR, and returns only a receipt without login", async t => {
    const { post, calls } = await setup(t);
    const response = await post();
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { submitted: true, offerId: valid.submissionId });
    assert.deepEqual(calls, [{ table: "QuotationOfferLinks", filter: { tokenHash } }, { table: "Companies", filter: { id: 42 } }, { name: "submit_linked_company_offer", args: {
        p_link_hash: tokenHash, p_vehicle_type: "Caddy",
        p_country: "FR", p_postal_code: "01", p_time_to_loading: 1.5, p_transit_time: 8,
        p_price: 1250.25, p_currency: "EUR", p_observations: "Available today", p_submission_id: valid.submissionId,
    } }]);
});

test("rejects malformed, oversized, and privileged fields before database access", async t => {
    const { post, calls } = await setup(t);
    for (const body of [
        { ...valid, companyId: 1 }, { ...valid, identityVerified: true }, { ...valid, htgApp: true },
        { ...valid, postalCode: "1" }, { ...valid, timeToLoading: -1 }, { ...valid, price: 0 },
        { ...valid, transitTime: 1.234 }, { ...valid, token: "bad" },
        { ...valid, vehicleType: "anything" }, { ...valid, country: "ZZ" },
    ]) assert.equal((await post(body)).status, 400);
    assert.deepEqual(calls, []);
});

test("validates currency, amounts, observation length, and submission IDs", () => {
    for (const changes of [
        { currency: "ABC" }, { timeToLoading: "" }, { timeToLoading: null },
        { price: "1e3" }, { price: "12.345" }, { price: 1e10 }, { price: Infinity },
        { quotationId: "10092" }, { submissionId: "not-a-uuid" }, { observations: "x".repeat(4001) },
    ]) assert.equal(publicOfferSchema.safeParse({ ...valid, ...changes }).success, false);
    assert.equal(publicOfferSchema.safeParse({ ...valid, currency: "gbp", price: 0.01 }).data.currency, "GBP");
});

test("postal codes accept 2–6 trimmed characters and preserve letters and leading zeros", () => {
    for (const postalCode of ['01', '31000', '01ABCD', '12 AB', ' 00123 ']) {
        assert.equal(publicOfferSchema.parse({ ...valid, postalCode }).postalCode, postalCode.trim());
    }
    for (const postalCode of ['', '1', '1234567', '  ']) {
        assert.equal(publicOfferSchema.safeParse({ ...valid, postalCode }).success, false);
    }
});

test("handles unavailable and closed quotations and unknown emails without leaking database errors", async t => {
    const { post, state } = await setup(t);
    for (const [code, status] of [["PT404", 404], ["PT410", 410], ["PT400", 400], ["PT409", 409], ["08006", 500]]) {
        state.rpcError = { code, message: "PRIVATE DATABASE DETAILS" };
        const response = await post();
        assert.equal(response.status, status);
        assert(!JSON.stringify(await response.json()).includes("PRIVATE"));
    }
});

test("limits public requests, including invalid submissions", async t => {
    const { post, calls } = await setup(t);
    for (let i = 0; i < 10; i++) assert.equal((await post({})).status, 400);
    const limited = await post();
    assert.equal(limited.status, 429);
    assert(limited.headers.has("retry-after"));
    assert.deepEqual(calls, []);
});

test("private context reveals only the quote and closing time; closed quotes are rejected", async t => {
    const { base, state } = await setup(t);
    const resolve = () => fetch(`${base}/api/v1/public/offer-context`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    });
    const response = await resolve();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { quotationId: 10092, offersCloseAt: "2099-01-01T00:00:00Z" });
    state.offersStatus = "closed";
    assert.equal((await resolve()).status, 410);
});

test("tampered links, account JWTs and email-only requests cannot submit offers", async t => {
    const { post, calls, state } = await setup(t);
    assert.equal((await post({ ...valid, token: 'B'.repeat(32) })).status, 404);
    assert.equal((await post({ ...valid, token: jwt.sign({ id: 1 }, process.env.ACCESS_TOKEN_SECRET) })).status, 400);
    const { token: ignored, ...legacy } = valid;
    assert.equal((await post({ ...legacy, quotationId: 10092, emailAddress: 'carrier@example.com' })).status, 400);
    state.companyEmail = 'changed@example.com';
    assert.equal((await post()).status, 404);
    assert(!calls.some(call => call.name === 'submit_linked_company_offer'));
});

test("only administrators can issue a private link for a chosen company", async t => {
    const { base, auth } = await setup(t);
    const issue = headers => fetch(`${base}/api/v1/internal/quotations/10092/offer-links`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ companyId: 42 }),
    });
    assert.equal((await issue({})).status, 401);
    assert.equal((await issue(auth(2))).status, 403);
    const response = await issue(auth(1));
    assert.equal(response.status, 201);
    const { url } = await response.json();
    assert.equal(new URL(url).search, '');
    assert.match(new URL(url).hash.slice(1), /^[A-Za-z0-9_-]{32}$/);
});

test("expired and revoked stored codes are rejected before reaching the submission RPC", async t => {
    const { post, state, calls } = await setup(t);
    state.linkExpires = '2020-01-01T00:00:00Z';
    assert.equal((await post()).status, 410);
    state.linkExpires = '2099-01-01T00:00:00Z';
    state.revokedAt = new Date().toISOString();
    assert.equal((await post()).status, 410);
    assert(!calls.some(call => call.name === 'submit_linked_company_offer'));
});

test("public route enforces JSON parsing and the 16 KB limit", async t => {
    const { base, post, calls } = await setup(t);
    const malformed = await fetch(`${base}/api/v1/public/offers`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    assert.equal(malformed.status, 400);
    assert.equal((await post({ ...valid, observations: "x".repeat(17000) })).status, 413);
    assert.deepEqual(calls, []);
});

test("offer listing rejects anonymous and external users and permits internal employees", async t => {
    const { base, auth, calls } = await setup(t);
    const url = `${base}/api/v1/internal/quotations/10092/offers?offset=50`;
    assert.equal((await fetch(url)).status, 401);
    const external = jwt.sign({ id: 2, userType: "external" }, process.env.ACCESS_TOKEN_SECRET);
    assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${external}` } })).status, 401);
    assert(!calls.some(call => call.table === "Offers"));
    const response = await fetch(url, { headers: auth(2) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.total, 51);
    assert.equal(body.hasMore, false);
    assert.deepEqual(calls.find(call => call.table === "Offers").filter, { quotationId: 10092 });
    assert.deepEqual(calls.find(call => call.table === "Offers").range, [50, 64]);
});

test("only administrators can close offers or change deadlines", async t => {
    const { base, auth, calls } = await setup(t);
    const url = `${base}/api/v1/internal/quotations/10092/offers-settings`;
    const patch = (body, headers = {}) => fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    assert.equal((await patch({ offersStatus: "closed" })).status, 401);
    assert.equal((await patch({ offersStatus: "closed" }, auth(2))).status, 403);
    assert.equal((await patch({ offersCloseAt: "2020-01-01T00:00:00Z" }, auth(1))).status, 400);
    const response = await patch({ offersStatus: "closed" }, auth(1));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).offersStatus, "closed");
    assert.deepEqual(calls.filter(call => call.update).map(call => call.update), [{ offersStatus: "closed" }]);
});

test("private history returns only the link's company and quotation, with safe fields and pagination", async t => {
    const { base, state, calls } = await setup(t);
    const ownRows = Array.from({ length: 11 }, (_, i) => ({
        id: `own-${i}`, quotationId: 10092, companyId: 42, emailAddress: 'private@example.com',
        vehicleType: 'Caddy', country: 'FR', postalCode: '01', timeToLoading: 1, transitTime: 8,
        price: 100 + i, currency: 'EUR', observations: 'Available', createdAt: '2026-12-30T12:00:00Z',
    }));
    state.historyRows = [
        { ...ownRows[0], id: 'another-company', companyId: 43 },
        { ...ownRows[0], id: 'another-quote', quotationId: 10093 },
        ...ownRows,
    ];
    const history = body => fetch(`${base}/api/v1/public/offer-history`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const first = await history({ token });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const result = await first.json();
    assert.equal(result.items.length, 10);
    assert.equal(result.total, 11);
    assert.equal(result.hasMore, true);
    assert.ok(result.items.every(row => row.id.startsWith('own-')));
    assert.ok(result.items.every(row => !('emailAddress' in row) && !('companyId' in row) && !('quotationId' in row)));
    const query = calls.find(call => call.table === 'Offers');
    assert.deepEqual(query.filter, { quotationId: 10092, companyId: 42 });
    assert.deepEqual(query.range, [0, 9]);
    const last = await (await history({ token, offset: 10 })).json();
    assert.equal(last.items.length, 1);
    assert.equal(last.hasMore, false);
    // Closing submissions doesn't disclose or remove the company's own history.
    state.offersStatus = 'closed';
    assert.equal((await history({ token })).status, 200);
});

test("history rejects unknown, expired and revoked codes and client-selected company/quote IDs", async t => {
    const { base, state, calls } = await setup(t);
    const history = body => fetch(`${base}/api/v1/public/offer-history`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    for (const body of [{ token, companyId: 43 }, { token, quotationId: 10093 }, { token, offset: -1 }, { token, offset: '0' }, {}]) {
        assert.equal((await history(body)).status, 400);
    }
    assert.equal((await history({ token: 'B'.repeat(32) })).status, 404);
    state.linkExpires = '2020-01-01T00:00:00Z';
    assert.equal((await history({ token })).status, 410);
    state.linkExpires = '2099-01-01T00:00:00Z';
    state.revokedAt = new Date().toISOString();
    assert.equal((await history({ token })).status, 410);
    assert.ok(!calls.some(call => call.table === 'Offers'));
});
