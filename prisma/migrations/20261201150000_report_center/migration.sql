CREATE TABLE "TrafficMetric" ("day" TEXT NOT NULL,"key" TEXT NOT NULL,"count" INTEGER NOT NULL DEFAULT 1,PRIMARY KEY ("day","key"));
CREATE TABLE "TrafficSeen" ("day" TEXT NOT NULL,"kind" TEXT NOT NULL,"hash" TEXT NOT NULL,PRIMARY KEY ("day","kind","hash"));
