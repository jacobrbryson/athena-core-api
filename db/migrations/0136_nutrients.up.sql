-- =====================================================================
-- 0136_nutrients.up.sql
-- More than macros (owner, 2026-12-12): the nutrients worth watching daily as
-- columns on a logged food and a starred one, the long tail (vitamins,
-- minerals) as JSON so a new one needs no migration, and optional daily
-- targets. The fields and their units live in src/services/nutrients.js.
--
-- NULL means nobody knows, never zero: a food whose sodium wasn't on the
-- label must not make the day look low in sodium.
--
-- portions: how many servings an entry's numbers add up to (NULL is one), so
-- "3 x lasagna" can be repeated or starred as the single serving it came from.
-- =====================================================================
ALTER TABLE nutrition_entry
  ADD COLUMN portions DECIMAL(6,2) NULL AFTER label,
  ADD COLUMN fiber_g DECIMAL(6,1) NULL AFTER water_oz,
  ADD COLUMN sugar_g DECIMAL(6,1) NULL AFTER fiber_g,
  ADD COLUMN sat_fat_g DECIMAL(6,1) NULL AFTER sugar_g,
  ADD COLUMN sodium_mg DECIMAL(7,1) NULL AFTER sat_fat_g,
  ADD COLUMN potassium_mg DECIMAL(7,1) NULL AFTER sodium_mg,
  ADD COLUMN caffeine_mg DECIMAL(6,1) NULL AFTER potassium_mg,
  ADD COLUMN alcohol_g DECIMAL(6,1) NULL AFTER caffeine_mg,
  ADD COLUMN micros JSON NULL AFTER alcohol_g;

ALTER TABLE nutrition_favorite
  ADD COLUMN fiber_g DECIMAL(6,1) NULL AFTER water_oz,
  ADD COLUMN sugar_g DECIMAL(6,1) NULL AFTER fiber_g,
  ADD COLUMN sat_fat_g DECIMAL(6,1) NULL AFTER sugar_g,
  ADD COLUMN sodium_mg DECIMAL(7,1) NULL AFTER sat_fat_g,
  ADD COLUMN potassium_mg DECIMAL(7,1) NULL AFTER sodium_mg,
  ADD COLUMN caffeine_mg DECIMAL(6,1) NULL AFTER potassium_mg,
  ADD COLUMN alcohol_g DECIMAL(6,1) NULL AFTER caffeine_mg,
  ADD COLUMN micros JSON NULL AFTER alcohol_g;

ALTER TABLE nutrition_target
  ADD COLUMN fiber_g DECIMAL(6,1) NULL AFTER water_oz,
  ADD COLUMN sugar_g DECIMAL(6,1) NULL AFTER fiber_g,
  ADD COLUMN sat_fat_g DECIMAL(6,1) NULL AFTER sugar_g,
  ADD COLUMN sodium_mg DECIMAL(7,1) NULL AFTER sat_fat_g,
  ADD COLUMN potassium_mg DECIMAL(7,1) NULL AFTER sodium_mg,
  ADD COLUMN caffeine_mg DECIMAL(6,1) NULL AFTER potassium_mg;
