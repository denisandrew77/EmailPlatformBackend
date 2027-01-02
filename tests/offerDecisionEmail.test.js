import assert from 'node:assert/strict';
import test from 'node:test';
import { createOfferDecisionEmailProcessor } from '../services/offerDecisionEmailService.js';
import { buildOfferDecisionEmail, decisionTemplateData } from '../templates/offerDecisionTemplate.js';
import { renderEmailTemplate } from '../templates/emailTemplateRenderer.js';

const snapshot = {
    quotation: { id: 10092, senderCountry: 'FR', senderCity: '<Toulouse>', senderPostalCode: '31000', senderDate: '2027-01-05', senderTime: '18:00', receiverCountry: 'ES', receiverCity: 'Benlloc', receiverDate: '2027-01-06', receiverTime: '08:00', observations: '<script>bad()</script>' },
    offer: { price: 600, currency: 'EUR' },
    goods: [{ goodsNumber: 3, goodsType: 'Pallets', goodsLength: 120, goodsWidth: 80, goodsHeight: 100, goodsWeight: 600 }],
};

test('approval and decline templates preserve the quote shell, escape data and omit private links', () => {
    const data = decisionTemplateData(snapshot, 'approved');
    const approved = renderEmailTemplate({ to: 'carrier@example.com', template: 'offerDecision', templateData: { ...data, offerUrl: 'bad-link' } });
    assert.equal(approved.subject, 'Offer approved — Quote 10092');
    assert.match(approved.html, /Offer approved/);
    assert.match(approved.html, /&#10003;/);
    assert.match(approved.html, /EUR 600\.00/);
    assert.match(approved.html, /background:#0b2a5b/);
    assert.match(approved.html, /&lt;Toulouse&gt;/);
    assert.match(approved.html, /&lt;script&gt;/);
    assert.doesNotMatch(approved.html, /Make an offer|<script>|bad-link/);
    assert.match(approved.text, /accepted your offer of EUR 600\.00/);
    const declined = buildOfferDecisionEmail(decisionTemplateData(snapshot, 'declined'));
    assert.match(declined.text, /will not be moving forward/);
    assert.match(declined.html, /Load order:/);
    assert.doesNotMatch(declined.html, /Offer approved|EUR 600\.00|Make an offer/);
    assert.doesNotMatch(declined.text, /EUR|600\.00/);
    assert.throws(() => buildOfferDecisionEmail({ outcome: 'approved', price: '<bad>', currency: 'EUR' }), /Invalid approved price/);
});

function setup({ failure, persistenceFailures = 0, brokenTemplate = false, noJob = false } = {}) {
    const updates = [];
    const sends = [];
    let stateAttempts = 0;
    const database = {
        rpc: async name => {
            assert.equal(name, 'claim_offer_decision_email');
            return { data: noJob ? null : { id: 'job-1', emailAddress: 'winner@example.com', kind: 'approved', snapshot: brokenTemplate ? {} : snapshot }, error: null };
        },
        from: table => {
            assert.equal(table, 'OfferDecisionEmails');
            return {
                update(values) { updates.push(values); return this; },
                eq(key, value) { assert.equal(key, 'id'); assert.equal(value, 'job-1'); return this; },
                in(key, values) { assert.equal(key, 'status'); assert.deepEqual(values, ['sending', 'uncertain']); return this; },
                select() { return this; },
                maybeSingle: async () => ++stateAttempts <= persistenceFailures ? { error: new Error('DB down') } : { data: { id: 'job-1' } },
            };
        },
    };
    const processor = createOfferDecisionEmailProcessor({ database, logger: { error() {} }, send: async email => {
        sends.push(email);
        if (failure) throw failure;
        return { data: { email_id: 'accepted-1' } };
    } });
    return { processor, updates, sends };
}

test('accepted notification is sent once even when saving the provider result needs retries', async () => {
    const { processor, updates, sends } = setup({ persistenceFailures: 2 });
    assert.equal(await processor(), true);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].to, 'winner@example.com');
    assert.equal(updates.length, 3);
    assert(updates.every(update => update.status === 'sent' && update.providerId === 'accepted-1'));
});

test('persistent state failure never calls the provider a second time', async () => {
    const { processor, sends } = setup({ persistenceFailures: 10 });
    await assert.rejects(processor(), /DB down/);
    assert.equal(sends.length, 1);
});

test('only definite pre-acceptance failures are retryable; ambiguous delivery is held', async () => {
    for (const [failure, expected] of [
        [Object.assign(new Error('Rejected'), { deliveryState: 'not_sent' }), 'failed'],
        [new Error('Network timed out after sending'), 'uncertain'],
    ]) {
        const { processor, sends, updates } = setup({ failure });
        await processor();
        assert.equal(sends.length, 1);
        assert.equal(updates[0].status, expected);
    }
});

test('a broken template is recorded as not sent and an empty outbox never sends', async () => {
    const broken = setup({ brokenTemplate: true });
    await broken.processor();
    assert.equal(broken.updates[0].status, 'failed');
    assert.equal(broken.sends.length, 0);
    const empty = setup({ noJob: true });
    assert.equal(await empty.processor(), false);
    assert.equal(empty.sends.length, 0);
});
