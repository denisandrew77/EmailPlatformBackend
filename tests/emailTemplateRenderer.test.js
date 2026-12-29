import assert from "node:assert/strict";
import test from "node:test";
import { renderEmailTemplate } from "../templates/emailTemplateRenderer.js";

test("quotation offer buttons link each actual recipient to the correct quotation", () => {
    const previousUrl = process.env.OFFER_FORM_URL;
    process.env.OFFER_FORM_URL = "https://offers.example.com/submit";
    try {
        for (const to of ["carrier+dispatch@example.com", "second@example.com"]) {
            const rendered = renderEmailTemplate({
                to,
                template: "quotationRequest",
                templateData: { loadOrder: 10092, recipientEmail: "wrong@example.com", goods: [] },
            });
            const href = rendered.html.match(/<a href="([^"]+)"[^>]*>Make an offer<span/)?.[1];
            assert.ok(href);
            const actions = [...rendered.html.matchAll(/<a href="([^"]+)"[^>]*>Make an offer<span/g)];
            assert.equal(actions.length, 1);
            assert.ok(actions.every((action) => action[1] === href));
            assert.ok(actions[0].index > rendered.html.indexOf("Hello,"));
            assert.ok(actions[0].index < rendered.html.indexOf("Load order:"));
            const url = new URL(href.replaceAll("&amp;", "&"));
            assert.equal(url.origin, "https://offers.example.com");
            assert.equal(url.pathname, "/submit");
            assert.equal(url.searchParams.get("quote"), "10092");
            assert.equal(url.searchParams.get("email"), to);
            assert.ok(rendered.text.includes(`Make an offer: ${url}`));
            assert.match(rendered.html, /bgcolor="#c7e8ff"/);
        }
    } finally {
        if (previousUrl === undefined) delete process.env.OFFER_FORM_URL;
        else process.env.OFFER_FORM_URL = previousUrl;
    }
});

test("quotation requests omit the offer action without a valid quote and individual recipient", () => {
    for (const job of [
        { to: "carrier@example.com", templateData: { loadOrder: "Q-100" } },
        { to: "carrier@example.com", templateData: { loadOrder: 2147483648 } },
        { to: ["first@example.com", "second@example.com"], templateData: { loadOrder: 10092 } },
        { to: "invalid", templateData: { loadOrder: 10092 } },
    ]) {
        const rendered = renderEmailTemplate({ ...job, template: "quotationRequest" });
        assert.doesNotMatch(rendered.html, /Make an offer/);
        assert.doesNotMatch(rendered.text, /Make an offer/);
    }
});

test("plain messages use the quotation email shell and escape custom content", () => {
    const rendered = renderEmailTemplate({
        to: "carrier@example.com",
        template: "plainMessage",
        templateData: {
            message: "Choose <one> category\nThank you",
            unsubscribeUrl: "https://example.com/unsubscribe?token=test",
        },
    });

    assert.equal(rendered.subject, "A message from ByExpress");
    assert.equal(
        rendered.text,
        "Choose <one> category\nThank you\n\nBest regards,\nByExpress Spain & France\n\nIf you do not want to receive our transport offers any more, please click here: https://example.com/unsubscribe?token=test",
    );
    assert.match(rendered.html, /background:#0b2a5b/);
    assert.match(rendered.html, /Choose &lt;one&gt; category\nThank you/);
    assert.match(rendered.html, /Best regards,/);
    assert.match(rendered.html, /If you do not want to receive our transport offers any more, please <a href="https:\/\/example\.com\/unsubscribe\?token=test"[^>]*>click here<\/a>\./);
    assert.match(rendered.text, /If you do not want to receive our transport offers any more, please click here: https:\/\/example\.com\/unsubscribe\?token=test/);
    assert.match(rendered.text, /https:\/\/example\.com\/unsubscribe\?token=test/);
    assert.doesNotMatch(rendered.text, /Hello,|Thank you for your answer/);
    assert.doesNotMatch(rendered.html, /Hello,|Thank you for your answer/);
    assert.doesNotMatch(rendered.html, /Choose <one>/);
});

test("quotation requests include the unsubscribe link in their plain-text alternative", () => {
    const rendered = renderEmailTemplate({
        to: "carrier@example.com",
        template: "quotationRequest",
        templateData: {
            loadOrder: "Q-100",
            loading: { country: "RO", postalCode: "010101", city: "Bucharest" },
            delivery: { country: "DE", postalCode: "10115", city: "Berlin" },
            goods: [],
            unsubscribeUrl: "https://example.com/unsubscribe?token=quote",
        },
    });

    assert.match(rendered.text, /If you do not want to receive our transport offers any more, please click here: https:\/\/example\.com\/unsubscribe\?token=quote/);
    assert.match(rendered.text, /https:\/\/example\.com\/unsubscribe\?token=quote/);
    assert.match(rendered.html, /href="https:\/\/example\.com\/unsubscribe\?token=quote"/);
    assert.match(rendered.html, /If you do not want to receive our transport offers any more, please <a href="https:\/\/example\.com\/unsubscribe\?token=quote"[^>]*>click here<\/a>\./);
});

test("quotation calendar dates render identically in every server timezone", () => {
    const originalZone = process.env.TZ;
    try {
        for (const zone of ["UTC", "Europe/Bucharest", "America/Los_Angeles"]) {
            process.env.TZ = zone;
            const rendered = renderEmailTemplate({
                template: "quotationRequest",
                templateData: {
                    loadOrder: 10063,
                    loading: { country: "FR", postalCode: "86100", city: "Chatellerault", date: "2026-11-04", time: "11.00" },
                    delivery: { country: "DE", postalCode: "30855", city: "Langenhagen", date: "2026-11-05", time: "08.00" },
                    goods: [],
                },
            });
            assert.match(rendered.text, /Loading: FR-86100 - Chatellerault - 04\.11\.26 - 11\.00/);
            assert.match(rendered.text, /Delivery: DE-30855 - Langenhagen - 05\.11\.26 - 08\.00/);
            assert.match(rendered.html, /DE-30855 - Langenhagen - 05\.11\.26 - 08\.00/);
        }
    } finally {
        if (originalZone === undefined) delete process.env.TZ;
        else process.env.TZ = originalZone;
    }
});
