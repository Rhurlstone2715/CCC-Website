-- Requeue only unchanged, unissued documents stopped by the known empty-query
-- code 1 bug. Keep their original GUID for safe lookup/recovery before creation.
UPDATE "QuickBooksExport" e SET "status"='QUEUED', "error"=NULL
WHERE e."status" IN ('ERROR','REVIEW') AND e."txnId" IS NULL AND e."externalGuid" IS NOT NULL AND e."number">0
AND e."error" LIKE 'QuickBooks rejected document confirmation (code 1).%'
AND (
 (e."kind"='ESTIMATE' AND EXISTS(SELECT 1 FROM "Estimate" s JOIN "Booking" b ON b."id"=s."bookingId" WHERE s."number"=e."documentId" AND s."numberPending" AND s."legacyNumber" IS NULL AND NOT b."quickBooksExcluded" AND s."snapshot"=e."snapshot"))
 OR (e."kind"='INVOICE' AND EXISTS(SELECT 1 FROM "FinalInvoice" s JOIN "Booking" b ON b."id"=s."bookingId" WHERE s."id"=e."documentId" AND s."numberPending" AND s."legacyNumber" IS NULL AND s."supersededAt" IS NULL AND NOT b."quickBooksExcluded" AND s."snapshot"=e."snapshot"))
);
