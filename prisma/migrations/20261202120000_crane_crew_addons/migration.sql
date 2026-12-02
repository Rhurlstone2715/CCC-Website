UPDATE "Product" SET "addOns" = array_prepend('rigger-banksman', "addOns")
WHERE "category" IN ('Rough Terrain Cranes','Boom Trucks')
AND NOT ('rigger-banksman' = ANY("addOns"));
