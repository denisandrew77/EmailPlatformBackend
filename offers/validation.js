import { z } from "zod";

// Legacy values remain accepted for already-open forms and idempotent retries.
export const offerVehicleTypes = [
    'Caddy', '3.5 T - Box', '3.5 T - Curtain', '7.5 T Truck', '10 T Truck',
    '12 T Truck', '15 T Truck', '18 T Truck', '24 T Truck',
    'Caddy / 3.5T Box', '3.5T Box', '3.5T CurtainSide', '7.5T Truck - 24T Truck',
];
const countries = new Set(("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW").split(" "));
const currencies = new Set(Intl.supportedValuesOf("currency"));
const decimal = (max, positive = false) => z.union([
    z.number().finite(),
    z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/).transform(Number),
]).pipe(z.number().finite().min(positive ? 0.01 : 0).max(max)
    .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 0.00001, "Use at most two decimal places"));

export const quotationIdSchema = z.string().regex(/^[1-9]\d{0,9}$/)
    .transform(Number).pipe(z.number().int().max(2147483647));

export const publicOfferSchema = z.object({
    token: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
    vehicleType: z.enum(offerVehicleTypes),
    country: z.string().trim().toUpperCase().refine(value => countries.has(value), "Select a valid country code"),
    postalCode: z.string().trim().min(2, "Use 2–6 characters").max(6, "Use 2–6 characters"),
    timeToLoading: decimal(8760),
    transitTime: decimal(8760),
    price: decimal(9999999999.99, true),
    currency: z.string().trim().toUpperCase().refine(value => currencies.has(value), "Select a valid currency").default("EUR"),
    observations: z.string().trim().max(4000).default(""),
    submissionId: z.string().uuid().optional(),
}).strict();

export const offerLinkSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) }).strict();
export const offerHistorySchema = offerLinkSchema.extend({ offset: z.number().int().min(0).max(1000000).default(0) });
export const issueOfferLinkSchema = z.object({ companyId: z.number().int().positive().max(2147483647) }).strict();

export const offerSettingsSchema = z.object({
    offersStatus: z.enum(["open", "closed"]).optional(),
    offersCloseAt: z.iso.datetime({ offset: true }).optional(),
}).strict().refine(value => Object.keys(value).length > 0, "Provide a status or deadline");
