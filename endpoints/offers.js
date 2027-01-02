import { Router, json } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from 'zod';
import { createOfferDecisionService } from '../offers/decisions.js';
import { createOfferService, OfferError } from "../offers/service.js";
import { publicOfferSchema, quotationIdSchema, offerSettingsSchema, offerLinkSchema, issueOfferLinkSchema, offerHistorySchema } from "../offers/validation.js";

function errors(logger) {
    return (error, req, res, next) => {
        if (error instanceof OfferError) return res.status(error.status).json({ error: error.message });
        if (error.type === "entity.too.large") return res.status(413).json({ error: "Offer request is too large" });
        if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
        if (error.status === 415) return res.status(415).json({ error: "Send uncompressed application/json" });
        logger.error("Offer request failed", { code: error.code || "unknown" });
        return res.status(500).json({ error: "Unable to process offer request" });
    };
}

export function createPublicOffersRouter({ database, logger = console, limiter }) {
    const router = Router();
    const service = createOfferService(database);
    const submissionLimiter = limiter ?? rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 10,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: { error: "Too many offer submissions. Try again later." },
    });
    const contextLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });
    router.post("/api/v1/public/offer-context", contextLimiter, json({ limit: "6kb", inflate: false }), async (req, res) => {
        res.set("Cache-Control", "no-store");
        const parsed = offerLinkSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: "Invalid quotation link" });
        res.json(await service.context(parsed.data.token));
    });
    router.post("/api/v1/public/offer-history", contextLimiter, json({ limit: "6kb", inflate: false }), async (req, res) => {
        res.set("Cache-Control", "no-store");
        const parsed = offerHistorySchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({ error: "Invalid offer history request" });
        res.json(await service.history(parsed.data.token, parsed.data.offset));
    });
    router.post("/api/v1/public/offers", submissionLimiter, json({ limit: "16kb", inflate: false }), async (req, res) => {
        res.set("Cache-Control", "no-store");
        const parsed = publicOfferSchema.safeParse(req.body);
        if (!parsed.success) return res.status(400).json({
            error: "Invalid offer fields",
            fields: [...new Set(parsed.error.issues.map(issue => issue.path.join(".") || "body"))],
        });
        const offerId = await service.submit(parsed.data);
        // Do not return company records, other offers, or details about email membership.
        return res.status(201).json({ submitted: true, offerId });
    });
    router.use(errors(logger));
    return router;
}

export function createInternalOffersRouter({ database, requireInternalUser, requireAdmin, logger = console }) {
    const router = Router();
    const service = createOfferService(database);
    const decisions = createOfferDecisionService(database);
    router.get('/api/v1/internal/quotations/:quotationId/offer-decision', requireInternalUser, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const id = quotationIdSchema.safeParse(req.params.quotationId);
        if (!id.success) return res.status(400).json({ error: 'Invalid quotation ID' });
        res.json({ decision: await decisions.status(id.data) });
    });
    router.post('/api/v1/internal/quotations/:quotationId/offer-decision', async (req, res) => {
        if (!(await requireAdmin(req, res))) return;
        res.set('Cache-Control', 'no-store');
        const id = quotationIdSchema.safeParse(req.params.quotationId);
        const body = z.object({ offerId: z.string().uuid() }).strict().safeParse(req.body);
        if (!id.success || !body.success) return res.status(400).json({ error: 'Choose a valid quotation and offer' });
        res.json({ decision: await decisions.approve(id.data, body.data.offerId, req.user.user.id), offersStatus: 'closed' });
    });
    router.post('/api/v1/internal/quotations/:quotationId/offer-decision/retry', async (req, res) => {
        if (!(await requireAdmin(req, res))) return;
        res.set('Cache-Control', 'no-store');
        const id = quotationIdSchema.safeParse(req.params.quotationId);
        if (!id.success) return res.status(400).json({ error: 'Invalid quotation ID' });
        res.json({ decision: await decisions.retry(id.data) });
    });
    router.post("/api/v1/internal/quotations/:quotationId/offer-links", async (req, res) => {
        if (!(await requireAdmin(req, res))) return;
        res.set("Cache-Control", "no-store");
        const id = quotationIdSchema.safeParse(req.params.quotationId);
        const parsed = issueOfferLinkSchema.safeParse(req.body);
        if (!id.success || !parsed.success) return res.status(400).json({ error: "Invalid quotation or company" });
        res.status(201).json(await service.issueLink(id.data, parsed.data.companyId));
    });
    router.get("/api/v1/internal/quotations/:quotationId/offers", requireInternalUser, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const id = quotationIdSchema.safeParse(req.params.quotationId);
        const offsetText = req.query.offset ?? "0";
        if (!id.success || typeof offsetText !== "string" || !/^\d{1,7}$/.test(offsetText)) {
            return res.status(400).json({ error: "Invalid quotation ID or offset" });
        }
        res.json(await service.list(id.data, Number(offsetText)));
    });
    router.patch("/api/v1/internal/quotations/:quotationId/offers-settings", async (req, res) => {
        if (!(await requireAdmin(req, res))) return;
        res.set("Cache-Control", "no-store");
        const id = quotationIdSchema.safeParse(req.params.quotationId);
        const parsed = offerSettingsSchema.safeParse(req.body);
        if (!id.success || !parsed.success) return res.status(400).json({ error: "Invalid quotation ID or offer settings" });
        if (parsed.data.offersCloseAt && Date.parse(parsed.data.offersCloseAt) <= Date.now()) {
            return res.status(400).json({ error: "Choose a future deadline, or close offers using offersStatus" });
        }
        res.json(await service.settings(id.data, parsed.data));
    });
    router.use(errors(logger));
    return router;
}
