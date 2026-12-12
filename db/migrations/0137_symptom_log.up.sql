-- =====================================================================
-- 0137_symptom_log.up.sql
-- The person's own symptom history (owner, 2026-12-12): one row per headache,
-- bout of constipation, sinus flare. Separate from family_health_status,
-- which is the family's shared watch on whoever is sick now; this is private
-- to the person and built to be lined up against food, sleep and recovery.
--
-- Dates are the person's own local dates, like nutrition_entry.eaten_on.
-- ended_on NULL means it is still going on.
-- =====================================================================
CREATE TABLE IF NOT EXISTS symptom_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  profile_id BIGINT NOT NULL,
  kind VARCHAR(32) NOT NULL,
  label VARCHAR(80) NULL,
  severity TINYINT UNSIGNED NULL,
  started_on DATE NOT NULL,
  started_time TIME NULL,
  ended_on DATE NULL,
  ended_time TIME NULL,
  notes VARCHAR(500) NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'manual',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_symptom_log_uuid (uuid),
  KEY idx_symptom_log_day (profile_id, started_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
