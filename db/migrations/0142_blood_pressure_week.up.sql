-- =====================================================================
-- 0142_blood_pressure_week.up.sql
-- "Measure for a week" (owner, 2026-12-25): seven days of blood pressure,
-- morning and evening, with a reminder at the two times the person picks.
-- docs/architecture/labs-and-blood-pressure.md.
--
-- The readings themselves stay in blood_pressure_reading; this holds only the
-- plan. active_key is the profile id while the week is the person's current
-- one and NULL afterwards, so the unique key allows one at a time.
-- next_due_at is the one reminder waiting; the push_ columns are its claim.
-- =====================================================================
CREATE TABLE IF NOT EXISTS blood_pressure_week (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  profile_id BIGINT NOT NULL,
  active_key BIGINT NULL,
  starts_on DATE NOT NULL,
  morning_time CHAR(5) NOT NULL,
  evening_time CHAR(5) NOT NULL,
  time_zone VARCHAR(64) NOT NULL,
  next_due_at DATETIME(3) NULL,
  push_claimed_at DATETIME(3) NULL,
  push_retry_at DATETIME(3) NULL,
  push_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  ended_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_blood_pressure_week_uuid (uuid),
  UNIQUE KEY uq_blood_pressure_week_active (active_key),
  KEY idx_blood_pressure_week_due (next_due_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
