-- =====================================================================
-- 0141_labs_and_blood_pressure.up.sql
-- Blood pressure readings and lab results (owner, 2026-12-25), private to the
-- person like symptom_log. docs/architecture/labs-and-blood-pressure.md.
--
-- Dates are the person's own local dates. Readings saved together share a
-- sitting_uuid: a sitting is averaged first, so three readings in one don't
-- outweigh one in another.
--
-- lab_result.value and its range are in the catalog's unit for the marker
-- (services/labMarkers.js); what the report printed is kept beside them, so a
-- wrong conversion can be found and repaired. marker NULL = a test the
-- catalog doesn't know. The photo of a report is never stored.
-- =====================================================================
CREATE TABLE IF NOT EXISTS blood_pressure_reading (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  profile_id BIGINT NOT NULL,
  sitting_uuid CHAR(36) NOT NULL,
  taken_on DATE NOT NULL,
  taken_time TIME NULL,
  systolic SMALLINT UNSIGNED NOT NULL,
  diastolic SMALLINT UNSIGNED NOT NULL,
  pulse SMALLINT UNSIGNED NULL,
  arm ENUM('left','right') NULL,
  notes VARCHAR(500) NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'manual',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_blood_pressure_uuid (uuid),
  KEY idx_blood_pressure_day (profile_id, taken_on),
  KEY idx_blood_pressure_sitting (sitting_uuid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lab_report (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  profile_id BIGINT NOT NULL,
  collected_on DATE NOT NULL,
  lab_name VARCHAR(120) NULL,
  fasting TINYINT(1) NULL,
  fasting_hours DECIMAL(4,1) NULL,
  notes VARCHAR(1000) NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'manual',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lab_report_uuid (uuid),
  KEY idx_lab_report_day (profile_id, collected_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lab_result (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  report_id BIGINT UNSIGNED NOT NULL,
  marker VARCHAR(40) NULL,
  printed_name VARCHAR(120) NOT NULL,
  comparator VARCHAR(2) NULL,
  value DECIMAL(14,4) NOT NULL,
  unit VARCHAR(30) NULL,
  printed_value VARCHAR(30) NOT NULL,
  printed_unit VARCHAR(30) NULL,
  printed_range VARCHAR(60) NULL,
  ref_low DECIMAL(14,4) NULL,
  ref_high DECIMAL(14,4) NULL,
  flag VARCHAR(4) NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_lab_result_uuid (uuid),
  KEY idx_lab_result_report (report_id),
  CONSTRAINT fk_lab_result_report FOREIGN KEY (report_id) REFERENCES lab_report (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
