BEGIN;
LOCK TABLE "InvoiceCounter", "EstimateCounter", "FinalInvoice", "Estimate", "EstimateArchive" IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO "InvoiceCounter" ("id", "lastNumber")
SELECT 1, GREATEST(6919, COALESCE(MAX("number"), 0)) FROM "FinalInvoice"
ON CONFLICT ("id") DO UPDATE SET "lastNumber"=GREATEST("InvoiceCounter"."lastNumber", EXCLUDED."lastNumber");
INSERT INTO "EstimateCounter" ("id", "lastNumber")
SELECT 1, GREATEST(524, COALESCE(MAX(n), 0)) FROM (SELECT "number" AS n FROM "Estimate" UNION ALL SELECT "number" FROM "EstimateArchive") issued
ON CONFLICT ("id") DO UPDATE SET "lastNumber"=GREATEST("EstimateCounter"."lastNumber", EXCLUDED."lastNumber");
ALTER TABLE "QuickBooksConnection" ADD COLUMN "testRequestedAt" TIMESTAMP(3), ADD COLUMN "lastVerifiedAt" TIMESTAMP(3);
ALTER TABLE "QuickBooksTicket" ADD COLUMN "testOnly" BOOLEAN NOT NULL DEFAULT false;
UPDATE "QuickBooksConnection" SET "testRequestedAt"=CURRENT_TIMESTAMP WHERE "id"=1;
COMMIT;
