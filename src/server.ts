import {correctParagonEstimateNumber} from './estimate-number-correction.js';
import{auditCompanyDirectory}from'./company-directory.js';
import{startFinalInvoiceDelivery,backfillInvoiceWatermarks}from'./final-invoices.js';
import {startRentalReminderDelivery} from './rental-reminders.js';
import {runConfiguredDocumentCorrection} from "./booking-document-correction.js";
import {runConfiguredTransportRepair} from './booking-transport-repair.js';
import {startReceiptEmailDelivery,refreshPaidDocumentBalances} from './receipts.js';
import { startAdminPushDelivery } from "./admin-push.js";
import { startCompanyLogoRefresh } from "./company-logos.js";
import { startEstimateEmailDelivery } from "./estimates.js";
import { serve } from "@hono/node-server";
import { app } from "./app.js";
import { ensureCatalogSeeded } from "./catalog.js";
import { startAccountEmailDelivery } from "./account-emails.js";
import { startGoogleCalendarSync } from "./google-calendar.js";
import { prisma } from "./db.js";

await ensureCatalogSeeded();
try{console.log("Company directory audit",JSON.stringify(await auditCompanyDirectory()));}catch{console.error("Company directory read-back audit unavailable; existing customer accounts remain unchanged.");}
await backfillInvoiceWatermarks();
await runConfiguredTransportRepair();
await refreshPaidDocumentBalances();
await runConfiguredDocumentCorrection();
try{await correctParagonEstimateNumber();}catch{console.error("Estimate numbering correction could not finish; existing documents remain unchanged. Check Admin QuickBooks.");}
const googleCalendarTimer = startGoogleCalendarSync();
const accountEmailTimer = startAccountEmailDelivery();
const estimateEmailTimer = startEstimateEmailDelivery();
const receiptEmailTimer=startReceiptEmailDelivery();
const companyLogoTimer=startCompanyLogoRefresh();
const adminPushTimer=startAdminPushDelivery();
const finalInvoiceTimer=startFinalInvoiceDelivery();
const rentalReminderTimer=startRentalReminderDelivery();

const port = Number(process.env.PORT) || 3000;
const server = serve({ fetch: app.fetch, port }, info => console.log(`Listening on port ${info.port}`));

function shutdown() {
  clearInterval(googleCalendarTimer);
  clearInterval(accountEmailTimer);
  clearInterval(estimateEmailTimer);
  clearInterval(receiptEmailTimer);
  clearInterval(companyLogoTimer);
  clearInterval(adminPushTimer);
  clearInterval(rentalReminderTimer);
  clearInterval(finalInvoiceTimer);
  server.close(() => {
    prisma.$disconnect().finally(() => process.exit(0));
  });
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
