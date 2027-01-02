import { buildQuotationRequestEmail } from "./quotationRequestTemplate.js";
import { buildPlainMessageEmail } from "./plainMessageTemplate.js";
import { buildOfferDecisionEmail } from "./offerDecisionTemplate.js";

export const renderEmailTemplate = (job) => {
    if (!job.template) {
        return job;
    }

    if (job.template === 'offerDecision') {
        return { ...job, ...buildOfferDecisionEmail(job.templateData) };
    }

    if (job.template === "quotationRequest") {
        const rendered = buildQuotationRequestEmail({
            ...job.templateData,
            recipientEmail: typeof job.to === "string" ? job.to : undefined,
        });
        return {
            ...job,
            subject: job.subject ?? rendered.subject,
            text: job.text ?? rendered.text,
            html: job.html ?? rendered.html,
        };
    }

    if (job.template === "plainMessage") {
        const rendered = buildPlainMessageEmail(job.templateData ?? {});
        return {
            ...job,
            subject: job.subject ?? rendered.subject,
            text: job.text ?? rendered.text,
            html: job.html ?? rendered.html,
        };
    }

    throw new Error(`Unknown email template: ${job.template}`);
};
