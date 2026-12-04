-- =====================================================================
-- 0133_body_target_starts.up.sql
-- Body targets get a direction (owner, 2026-12-04). A weight range read
-- "185–200 lb" as reached at 196.5 when the goal was 200, and progress bars
-- counted from the oldest reading in a 90-day window. Now each body target is
-- a goal plus where it started from; the Health page fills the start with the
-- current reading when it's left blank.
-- The old range columns stay (unread) so the down migration loses nothing;
-- the goal is carried over from the high end of the range, else the low.
-- =====================================================================
ALTER TABLE nutrition_target
  ADD COLUMN target_weight_kg DECIMAL(5,2) NULL AFTER target_weight_high_kg,
  ADD COLUMN start_weight_kg DECIMAL(5,2) NULL AFTER target_weight_kg,
  ADD COLUMN start_body_fat_percent DECIMAL(4,1) NULL AFTER target_body_fat_percent,
  ADD COLUMN start_lean_mass_kg DECIMAL(5,2) NULL AFTER target_lean_mass_kg;

UPDATE nutrition_target SET target_weight_kg = COALESCE(target_weight_high_kg, target_weight_low_kg)
 WHERE target_weight_kg IS NULL;
