// Omitted fields must stay omitted on updates made by older clients.
export function companyDetailValues(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const data = {};
    for (const [field, limit] of [['contactPerson', 255], ['address', 1000]]) {
        if (!Object.hasOwn(body, field)) continue;
        if (typeof body[field] !== 'string' || body[field].trim().length > limit) return null;
        data[field] = body[field].trim();
    }
    if (Object.hasOwn(body, 'internalTestCategory')) {
        if (typeof body.internalTestCategory !== 'boolean') return null;
        data.is_test = body.internalTestCategory;
    }
    return data;
}
