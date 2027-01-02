import dotenv from "dotenv";
import { DeleteMessageCommand, ReceiveMessageCommand } from "@aws-sdk/client-sqs";
import { fileURLToPath } from "url";
import path from "path";
import { sqsClient } from "../aws/awsClients.js";
import { supabase } from "../SupabaseClient/supabaseClient.js";
import { sendEmail } from "../services/emailSenderService.js";
import { renderEmailTemplate } from "../templates/emailTemplateRenderer.js";
import { createOfferDecisionEmailProcessor } from '../services/offerDecisionEmailService.js';

dotenv.config();

const waitTimeSeconds = Number(process.env.SQS_WAIT_TIME_SECONDS ?? 20);
const maxMessages = Number(process.env.SQS_MAX_MESSAGES ?? 5);
const sendDelayMs = Number(process.env.MAIL_SEND_DELAY_MS ?? 250);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const receiveMessages = async (pollWait = waitTimeSeconds) => {
    const queueUrl = process.env.SQS_EMAIL_QUEUE_URL;

    if (!queueUrl) {
        throw new Error("SQS_EMAIL_QUEUE_URL is not configured");
    }

    const command = new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: maxMessages,
        WaitTimeSeconds: pollWait,
    });

    const response = await sqsClient.send(command);
    return response.Messages ?? [];
};

const deleteMessage = async (receiptHandle) => {
    const queueUrl = process.env.SQS_EMAIL_QUEUE_URL;

    if (!queueUrl) {
        throw new Error("SQS_EMAIL_QUEUE_URL is not configured");
    }

    const command = new DeleteMessageCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: receiptHandle,
    });

    await sqsClient.send(command);
};

export const createCompanyEmailEligibilityChecker = (database, logger = console) => async (job) => {
    const companyId = job.metadata?.companyId;

    if (!companyId) return true;

    const { data: company, error } = await database
        .from("Companies")
        .select("id, unsubscribed, threeTonnCategory, sevenTonnCategory, caddyCategory, is_test")
        .eq("id", companyId)
        .maybeSingle();

    if (error) throw error;

    if (!company) {
        logger.warn(`Skipped email to ${job.to}: company ${companyId} no longer exists`);
        return false;
    }

    if (company.unsubscribed === true) {
        logger.log(`Skipped email to ${job.to}: company ${companyId} is unsubscribed`);
        return false;
    }

    if (job.metadata?.campaignType === 'company'
        && (job.metadata.internalTestCategory === true) !== (company.is_test === true)) {
        logger.log(`Skipped email to ${job.to}: internal/test membership changed`);
        return false;
    }

    if (
        job.metadata?.campaignType === "uncategorized-companies"
        && (
            company.is_test === true
            || company.threeTonnCategory === true
            || company.sevenTonnCategory === true
            || company.caddyCategory === true
        )
    ) {
        logger.log(`Skipped email to ${job.to}: company ${companyId} now has a category`);
        return false;
    }

    return true;
};

const canSendCompanyEmail = createCompanyEmailEligibilityChecker(supabase);
const processOfferDecisionEmail = createOfferDecisionEmailProcessor({ database: supabase, send: sendEmail });

const processMessage = async (message) => {
    const job = JSON.parse(message.Body);

    if (!(await canSendCompanyEmail(job))) {
        await deleteMessage(message.ReceiptHandle);
        return;
    }

    const email = renderEmailTemplate(job);
    await sendEmail(email);
    await deleteMessage(message.ReceiptHandle);
    console.log(`Sent email to ${job.to}`);
};

export const startEmailWorker = async () => {
    console.log("Email worker started");

    while (true) {
        let decisionBatchFull = false;
        try {
            // These DB outbox jobs must preserve winner-first ordering, independent of SQS order.
            let count = 0;
            while (count < 5 && await processOfferDecisionEmail()) {
                count++;
                await sleep(sendDelayMs);
            }
            decisionBatchFull = count === 5;
        } catch (error) {
            console.error('Offer decision email polling failed', { code: error.code || 'unknown' });
        }
        try {
            // Keep checking SQS fairly, but avoid a long empty poll while draining decision emails.
            const messages = await receiveMessages(decisionBatchFull ? 0 : waitTimeSeconds);

            for (const message of messages) {
                try {
                    await processMessage(message);
                    await sleep(sendDelayMs);
                } catch (error) {
                    console.error("Email job failed. It will be retried by SQS.", error);
                }
            }
        } catch (error) {
            console.error("Worker polling failed", error);
            await sleep(5000);
        }
    }
};

const isDirectExecution = process.argv[1]
    ? fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
    : false;

if (isDirectExecution) {
    startEmailWorker();
}
