ALTER TABLE nutrition_target
  DROP COLUMN caffeine_mg, DROP COLUMN potassium_mg, DROP COLUMN sodium_mg,
  DROP COLUMN sat_fat_g, DROP COLUMN sugar_g, DROP COLUMN fiber_g;
ALTER TABLE nutrition_favorite
  DROP COLUMN micros, DROP COLUMN alcohol_g, DROP COLUMN caffeine_mg, DROP COLUMN potassium_mg,
  DROP COLUMN sodium_mg, DROP COLUMN sat_fat_g, DROP COLUMN sugar_g, DROP COLUMN fiber_g;
ALTER TABLE nutrition_entry
  DROP COLUMN portions, DROP COLUMN micros, DROP COLUMN alcohol_g, DROP COLUMN caffeine_mg, DROP COLUMN potassium_mg,
  DROP COLUMN sodium_mg, DROP COLUMN sat_fat_g, DROP COLUMN sugar_g, DROP COLUMN fiber_g;
