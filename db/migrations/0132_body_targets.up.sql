-- =====================================================================
-- 0132_body_targets.up.sql
-- Body-composition targets (owner, 2026-12-04): beside the target weight
-- range, a target body-fat percentage and a target lean mass, so the Health
-- page's Progress card can show how far along each one is. Optional, like
-- every other target.
-- =====================================================================
ALTER TABLE nutrition_target
  ADD COLUMN target_body_fat_percent DECIMAL(4,1) NULL AFTER target_weight_high_kg,
  ADD COLUMN target_lean_mass_kg DECIMAL(5,2) NULL AFTER target_body_fat_percent;
