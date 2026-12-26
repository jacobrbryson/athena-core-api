-- =====================================================================
-- 0143_estimated_nutrients.up.sql
-- Fiber and saturated fat for every food (owner, 2026-12-26). When neither the
-- label nor the person gave one, services/nutrientFill.js estimates it, and
-- `estimated` names which of the row's numbers are such estimates, comma
-- separated ("fiber_g,sat_fat_g"). NULL: none are. Correcting a number takes
-- its name off the list.
-- =====================================================================
ALTER TABLE nutrition_entry ADD COLUMN estimated VARCHAR(80) NULL AFTER micros;
ALTER TABLE nutrition_favorite ADD COLUMN estimated VARCHAR(80) NULL AFTER micros;
