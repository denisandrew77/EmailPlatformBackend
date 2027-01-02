// Writes standalone HTML previews only. No queue, database, or email provider access.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { buildOfferDecisionEmail } from '../templates/offerDecisionTemplate.js';
const logo = await readFile(new URL('../assets/byexpressWhite.png', import.meta.url));
process.env.BYEXPRESS_LOGO_URL = `data:image/png;base64,${logo.toString('base64')}`;
const dir = new URL('../artifacts/offer-decisions/', import.meta.url);
await mkdir(dir, { recursive: true });
const example = {
    loadOrder: 10092,
    loading: { country: 'FR', postalCode: '31000', city: 'Toulouse', date: '2027-01-05', time: '18:00' },
    delivery: { country: 'ES', postalCode: '12181', city: 'Benlloc', date: '2027-01-06', time: '08:00' },
    goods: [{ number: 3, type: 'Pallets', length: 120, width: 80, height: 100, weight: 600, stack: false }],
    observations: 'Please keep us informed of your collection and delivery times.',
};
for (const outcome of ['approved', 'declined']) {
    const email = buildOfferDecisionEmail({ ...example, outcome, ...(outcome === 'approved' ? { price: 600, currency: 'EUR' } : {}) });
    await writeFile(new URL(`${outcome}.html`, dir), email.html);
    console.log(`Created ${outcome}.html`);
}
