-- Aggregate topic/action counts only. No chat transcripts, customer IDs or IP addresses.
CREATE TABLE "AssistantMetric" ("day" TEXT NOT NULL,"key" TEXT NOT NULL,"count" INTEGER NOT NULL DEFAULT 1,PRIMARY KEY("day","key"));
