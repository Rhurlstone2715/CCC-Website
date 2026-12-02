UPDATE "Product"
SET "rates" = jsonb_set("rates", '{hourly}', '35'::jsonb, true)
WHERE "id" = 'rigger-banksman';
