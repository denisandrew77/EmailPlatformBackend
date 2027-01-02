import { recordEmailUsage } from "./emailAllowanceService.js";

const getSenderEmail = () => {
    if (!process.env.SMTP2GO_FROM_EMAIL) {
        throw Object.assign(new Error("SMTP2GO_FROM_EMAIL is not configured"), { deliveryState: 'not_sent' });
    }

    const senderName = process.env.SMTP2GO_FROM_NAME || "ByExpress";
    return `"${senderName}" <${process.env.SMTP2GO_FROM_EMAIL}>`;
};

export const sendEmail = async ({ to, subject, text, html }, recordUsage = recordEmailUsage) => {
    const apiKey = process.env.SMTP2GO_API_KEY;
    if (!apiKey) throw Object.assign(new Error("SMTP2GO_API_KEY is not configured"), { deliveryState: 'not_sent' });

    const recipients = Array.isArray(to) ? to : [to];
    if (!recipients.length || recipients.some((recipient) => typeof recipient !== "string" || !recipient.trim())) {
        throw Object.assign(new Error("Email requires at least one recipient"), { deliveryState: 'not_sent' });
    }

    const response = await fetch("https://api.smtp2go.com/v3/email/send", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-Smtp2go-Api-Key": apiKey,
        },
        body: JSON.stringify({
            sender: getSenderEmail(),
            to: recipients,
            subject,
            ...(text ? { text_body: text } : {}),
            ...(html ? { html_body: html } : {}),
            fastaccept: false,
        }),
        signal: AbortSignal.timeout(20000),
    });

    let result;
    try {
        result = await response.json();
    } catch {
        throw new Error(`SMTP2GO returned an invalid response (HTTP ${response.status})`);
    }

    const data = result?.data;
    await recordUsage(result);
    // SMTP2GO can return HTTP 200 even when recipients were rejected.
    if (!response.ok || data?.error || data?.error_code || data?.failed > 0 || data?.failures?.length || data?.succeeded !== recipients.length) {
        const error = new Error(`SMTP2GO send failed (HTTP ${response.status}): ${data?.error_code || "recipient acceptance failed"}`);
        if (data?.succeeded === 0 && (data?.failed > 0 || data?.error_code || data?.error)) error.deliveryState = 'not_sent';
        throw error;
    }

    return result;
};
