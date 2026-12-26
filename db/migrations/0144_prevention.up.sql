-- =====================================================================
-- 0144_prevention.up.sql
-- The prevention checklist (owner, 2026-12-26): which vaccines and screenings
-- the person has had, private to them like their labs. What there is to have,
-- and for whom, is code: src/services/preventionCatalog.js.
--
-- prevention_record: one row per item. done_on NULL with status 'done' is "had
-- it, not sure when". next_on: when it's due again, if the test they had or
-- their doctor sets it; NULL leaves it to the catalog.
-- prevention_setup: whose screenings to show. No row: not asked yet.
-- =====================================================================
CREATE TABLE IF NOT EXISTS prevention_record (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  profile_id BIGINT NOT NULL,
  item VARCHAR(40) NOT NULL,
  status ENUM('done','not_for_me') NOT NULL,
  done_on DATE NULL,
  next_on DATE NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'manual',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_prevention_item (profile_id, item)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS prevention_setup (
  profile_id BIGINT NOT NULL,
  screenings ENUM('men','women','both') NOT NULL,
  birth_year SMALLINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
