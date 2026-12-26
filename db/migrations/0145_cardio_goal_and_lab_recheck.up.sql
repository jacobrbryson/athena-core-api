-- =====================================================================
-- 0145_cardio_goal_and_lab_recheck.up.sql
-- Two things the person sets for themselves (owner, 2026-12-26).
--
-- nutrition_target.cardio_minutes: cardio minutes a week, counted by
-- services/workoutHistory.js cardioMinutes.
-- lab_recheck: the day they mean to have their labs done again by. latest_on is
-- the newest report's day when it was set: a newer report from around the date
-- (or after) settles it, an early one-off test doesn't. Nothing is sent.
-- =====================================================================
ALTER TABLE nutrition_target ADD COLUMN cardio_minutes SMALLINT UNSIGNED NULL AFTER sleep_hours;

CREATE TABLE IF NOT EXISTS lab_recheck (
  profile_id BIGINT NOT NULL,
  recheck_on DATE NOT NULL,
  latest_on DATE NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
