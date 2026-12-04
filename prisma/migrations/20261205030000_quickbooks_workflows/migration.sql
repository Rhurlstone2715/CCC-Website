BEGIN;
ALTER TABLE "Booking" ADD COLUMN "paymentConfirmedAt" TIMESTAMP(3);
ALTER TABLE "Estimate" ADD COLUMN "numberPending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EstimateArchive" ADD COLUMN "numberPending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "FinalInvoice" ADD COLUMN "numberPending" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "QuickBooksConnection" ADD COLUMN "managedNumbering" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "customerSyncAt" TIMESTAMP(3), ADD COLUMN "loyaltySync" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "QuickBooksTicket" ADD COLUMN "context" JSONB;
ALTER TABLE "QuickBooksExport" ADD COLUMN "documentId" INTEGER;
UPDATE "QuickBooksConnection" SET "managedNumbering"=true, "customerSyncAt"=CURRENT_TIMESTAMP, "loyaltySync"=true, "enabledAt"=COALESCE("enabledAt",CURRENT_TIMESTAMP) WHERE "id"=1;

CREATE UNIQUE INDEX "QuickBooksExport_kind_documentId_key" ON "QuickBooksExport"("kind","documentId");

ALTER TABLE "User" ADD COLUMN "quickBooksSyncReadyAt" TIMESTAMP(3);
ALTER TABLE "QuickBooksExport" ADD COLUMN "parentListId" TEXT;

ALTER TABLE "QuickBooksExport" ADD COLUMN "externalGuid" TEXT;
CREATE UNIQUE INDEX "QuickBooksExport_externalGuid_key" ON "QuickBooksExport"("externalGuid");
COMMIT;
