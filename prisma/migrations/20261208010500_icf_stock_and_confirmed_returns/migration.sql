BEGIN;
-- Owner confirmed all existing ICF brace rentals returned. Preserve quantities,
-- prices, saved PDFs, payments and booking statuses; release only their inventory.
UPDATE "Product" SET "availableQuantity"=350 WHERE "id"='plumwall';
UPDATE "Booking" b
SET "items"=(SELECT jsonb_agg(
  CASE WHEN item->>'id'='plumwall'
    AND COALESCE(
      CASE WHEN item->>'sessionStart' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$'
        THEN (item->>'sessionStart')::timestamp AT TIME ZONE 'America/Cayman' END,
      CASE WHEN b."scheduleStart" IS NOT NULL THEN b."scheduleStart"::date::timestamp AT TIME ZONE 'America/Cayman'
        ELSE (b."startDate"::date + COALESCE(b."startTime",'00:00')::time) AT TIME ZONE 'America/Cayman' END
    ) <= TIMESTAMPTZ '2026-12-08 01:03:54+00'
  THEN item || jsonb_build_object('inventoryReturnedAt','2026-12-08T01:03:54.000Z')
  ELSE item END ORDER BY ord)
  FROM jsonb_array_elements(b."items") WITH ORDINALITY AS rows(item,ord))
WHERE b."status" IN ('PENDING','APPROVED','PAID')
  AND b."createdAt" <= TIMESTAMP '2026-12-08 01:03:54'
  AND jsonb_typeof(b."items")='array'
  AND b."items" @> '[{"id":"plumwall"}]'::jsonb;
COMMIT;
