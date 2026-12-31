import { Router, json } from 'express';
import { z } from 'zod';

const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const rowSchema = z.object({
    rowNumber: z.number().int().min(2).max(1048576),
    name: z.string().trim().min(1).max(255),
    emailAddress: z.string().trim().toLowerCase().max(254).email(),
    country: z.string().regex(/^[A-Z]{2}$/).refine(value => /^[A-Z]{2}$/.test(value) && regions.of(value) !== undefined),
    fiscalCode: z.string().trim().min(1).max(64),
}).strict();
const schema = z.object({ rows: z.array(rowSchema).min(1).max(1000)
    .refine(rows => new Set(rows.map(row => row.rowNumber)).size === rows.length, 'Repeated row numbers') }).strict();

export function createCompanyImportRouter({ database, requireAdmin, logger = console }) {
    const router = Router();
    router.use(async (req, res, next) => {
        if (await requireAdmin(req, res)) next();
    });
    router.use(json({ limit: '1mb', inflate: false }));
    for (const [path, commit] of [['/preview', false], ['/commit', true]]) {
        router.post(path, async (req, res) => {
            res.set('Cache-Control', 'no-store');
            const parsed = schema.safeParse(req.body);
            if (!parsed.success) return res.status(400).json({ error: 'Check the company fields and use at most 1,000 rows.' });
            try {
                const { data, error } = await database.rpc('import_companies_from_excel', { p_rows: parsed.data.rows, p_commit: commit });
                if (error) throw error;
                return res.json(data);
            } catch (error) {
                logger.error('Company import failed', { code: error.code || 'unknown' });
                res.status(500).json({ error: commit
                    ? 'The import could not be confirmed. You can retry safely; existing emails will be skipped.'
                    : 'Unable to check this import. Please try again.' });
            }
        });
    }
    router.use((error, req, res, next) => {
        if (error.type === 'entity.too.large') return res.status(413).json({ error: 'The import is too large.' });
        if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid import data.' });
        if (error.status === 415) return res.status(415).json({ error: 'Use uncompressed JSON import data.' });
        next(error);
    });
    return router;
}
