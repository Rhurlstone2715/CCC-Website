ALTER TABLE "QuickBooksConnection" ADD COLUMN "depositAccount" TEXT, ADD COLUMN "paymentsEnabledAt" TIMESTAMP(3);

ALTER TABLE "Booking" ADD COLUMN "paymentCurrency" TEXT;
