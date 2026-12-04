CREATE TABLE "EstimateNumberRepair" ("key" TEXT PRIMARY KEY, "status" TEXT NOT NULL DEFAULT 'PENDING', "result" JSONB, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
INSERT INTO "EstimateNumberRepair" ("key") VALUES ('paragon-estimate-557-to-525');
ALTER TABLE "EstimateCounter" ALTER COLUMN "lastNumber" SET DEFAULT 524;
