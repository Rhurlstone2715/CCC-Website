BEGIN;
LOCK TABLE "Estimate", "EstimateArchive", "FinalInvoice", "EstimateCounter", "InvoiceCounter" IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE "Booking" ADD COLUMN "quickBooksExcluded" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "quickBooksInvoiceNumber" INTEGER;
ALTER TABLE "Estimate" ADD COLUMN "legacyNumber" INTEGER;
ALTER TABLE "EstimateArchive" ADD COLUMN "legacyNumber" INTEGER;
ALTER TABLE "FinalInvoice" ADD COLUMN "legacyNumber" INTEGER;
-- The current Paragon test estimate is the first document in the new sequence.
UPDATE "Booking" SET "quickBooksExcluded"=true WHERE "id" IS DISTINCT FROM (SELECT "bookingId" FROM "Estimate" WHERE "number"=557);
UPDATE "Estimate" SET "legacyNumber"="number", "number"=-"number", "emailSuppressed"=true WHERE "number">0 AND "number"<>557;
UPDATE "EstimateArchive" SET "legacyNumber"="number", "number"=-"number" WHERE "number">0;
UPDATE "FinalInvoice" SET "legacyNumber"="number", "number"=-"number" WHERE "number">0;
-- Store the owner's actual Desktop references, restricted by booking and identity.
UPDATE "Booking" SET "quickBooksInvoiceNumber"=6905 WHERE "id"=11 AND lower("customerName") LIKE '%hislop%';
UPDATE "Booking" b SET "quickBooksInvoiceNumber"=6889 WHERE b."id"=13 AND (regexp_replace(lower(COALESCE(b."company",'')||COALESCE(b."customerName",'')), '[^a-z0-9]', '', 'g') LIKE '%jrconstruction%' OR EXISTS(SELECT 1 FROM "Company" c WHERE c."id"=b."companyAccountId" AND regexp_replace(lower(c."name"),'[^a-z0-9]','','g') LIKE '%jrconstruction%') OR EXISTS(SELECT 1 FROM "User" u WHERE u."id"=b."userId" AND regexp_replace(lower(COALESCE(u."company",'')),'[^a-z0-9]','','g') LIKE '%jrconstruction%'));
UPDATE "FinalInvoice" i SET "legacyNumber"=b."quickBooksInvoiceNumber" FROM "Booking" b WHERE i."bookingId"=b."id" AND b."quickBooksInvoiceNumber" IS NOT NULL AND i."supersededAt" IS NULL;
UPDATE "QuickBooksExport" SET "key"='LEGACY-'||"key", "number"=CASE WHEN "kind" IN ('ESTIMATE','INVOICE') THEN -ABS("number") ELSE "number" END, "error"='Legacy website record excluded from Desktop import. Previous status: '||"status", "status"='LEGACY' WHERE NOT ("kind"='ESTIMATE' AND "number"=557) AND "key" NOT LIKE 'LEGACY-%';
DELETE FROM "QuickBooksTicket";
INSERT INTO "InvoiceCounter" ("id","lastNumber") VALUES (1,6919) ON CONFLICT ("id") DO UPDATE SET "lastNumber"=6919;
INSERT INTO "EstimateCounter" ("id","lastNumber") VALUES (1,524) ON CONFLICT ("id") DO UPDATE SET "lastNumber"=524;
UPDATE "EstimateNumberRepair" SET "status"='PENDING', "result"=NULL WHERE "key"='paragon-estimate-557-to-525' AND "status"<>'APPLIED';
COMMIT;
