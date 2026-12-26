-- The estimates go with their mark: unmarked, they'd pass for label numbers.
UPDATE nutrition_entry SET fiber_g = IF(FIND_IN_SET('fiber_g', estimated), NULL, fiber_g), sat_fat_g = IF(FIND_IN_SET('sat_fat_g', estimated), NULL, sat_fat_g) WHERE estimated IS NOT NULL;
UPDATE nutrition_favorite SET fiber_g = IF(FIND_IN_SET('fiber_g', estimated), NULL, fiber_g), sat_fat_g = IF(FIND_IN_SET('sat_fat_g', estimated), NULL, sat_fat_g) WHERE estimated IS NOT NULL;
ALTER TABLE nutrition_favorite DROP COLUMN estimated;
ALTER TABLE nutrition_entry DROP COLUMN estimated;
