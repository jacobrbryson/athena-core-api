-- =====================================================================
-- 0147_project_percent_complete.up.sql
-- How far along the person says a project is, 0 to 100 (owner, 2026-12-26).
--
-- Completion is otherwise counted from ticked steps, which reads 0% when most
-- of the work was finished before any step was written down. NULL means "count
-- the steps". Only the person sets it; nothing derived writes here.
-- =====================================================================
ALTER TABLE athena_project ADD COLUMN percent_complete TINYINT UNSIGNED NULL AFTER budget_note;
