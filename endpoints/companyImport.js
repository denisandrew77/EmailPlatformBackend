import { Router, raw } from 'express';
import { parseCompanyExcel } from '../services/companyExcelParser.js';

const categories = new Set(['threeTonnCategory', 'sevenTonnCategory', 'none', 'internalTestCategory']);

export function createCompanyImportRouter({ database, requireAdmin, logger = console, parseWorkbook = parseCompanyExcel }) {
    const router = Router();
    let processing = false;
    router.post('/upload', async (req, res, next) => {
        if (await requireAdmin(req, res)) next();
    }, raw({ type: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'], limit: '2mb', inflate: false }), async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (typeof req.query.category !== 'string' || !categories.has(req.query.category)) {
            return res.status(400).json({ error: 'Select a company category before uploading.' });
        }
        if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Upload an Excel .xlsx file.' });
        if (processing) return res.status(503).json({ error: 'Another company file is being imported. Please try again shortly.' });
        processing = true;
        try {
            let rows;
            try { rows = await parseWorkbook(req.body); }
            catch (error) { return res.status(400).json({ error: error.message }); }
            const { data, error } = await database.rpc('import_companies_from_excel_category', { p_rows: rows, p_category: req.query.category });
            if (error) throw error;
            res.json({ createdCount: data.createdCount, existingCount: data.existingCount, duplicateCount: data.duplicateCount });
        } catch (error) {
            logger.error('Company import failed', { code: error.code || 'unknown' });
            res.status(500).json({ error: 'The import could not be confirmed. Retry safely; existing emails will be skipped.' });
        } finally { processing = false; }
    });
    router.use((error, req, res, next) => {
        if (error.type === 'entity.too.large') return res.status(413).json({ error: 'The Excel file must be 2 MB or smaller.' });
        if (error.status === 415) return res.status(415).json({ error: 'Use an uncompressed .xlsx upload.' });
        next(error);
    });
    return router;
}
