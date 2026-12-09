ALTER TABLE "Booking" ADD COLUMN "documentRecipientEmail" TEXT;
ALTER TABLE "QuickBooksExport" ADD COLUMN "legacyCustomerListId" TEXT;
-- Retain the prior staff Customer:Job ListID for audit. Never delete or reparent
-- Desktop records or their transactions when switching to company-only billing.
UPDATE "QuickBooksExport" SET "legacyCustomerListId"="txnId"
WHERE "kind"='CUSTOMER' AND "parentListId" IS NOT NULL AND "txnId" IS NOT NULL AND "txnId"<>"parentListId";
