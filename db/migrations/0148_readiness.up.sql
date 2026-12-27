-- =====================================================================
-- 0148_readiness.up.sql
-- The readiness board (owner, 2026-12-26 design, built 2026-12-27) and the
-- supplies the kids count for it. See docs/architecture/readiness-board.md.
--
-- Cash is only ever good / low / out: no amount, no place, no note.
-- Conventions match 0001-0147: no enforced FKs.
-- =====================================================================

-- One row per family per item once anyone has answered or changed it. The
-- built-in items live in src/services/readiness/rules.js; a family's own item
-- is a row whose key starts with "own-".
CREATE TABLE IF NOT EXISTS athena_readiness_item (
  family_id     BIGINT           NOT NULL,
  item_key      VARCHAR(48)      NOT NULL,
  label         VARCHAR(80)      NULL,                   -- a family's own item only
  level         VARCHAR(8)       NULL,                   -- good | low | out
  amount        INT UNSIGNED     NULL,                   -- counted supplies
  working       INT UNSIGNED     NULL,                   -- of those, how many work
  target        INT UNSIGNED     NULL,                   -- the family's own goal; null = the built-in one
  note          VARCHAR(200)     NULL,
  hidden        TINYINT(1)       NOT NULL DEFAULT 0,
  photo_id      BIGINT           NULL,                   -- athena_gm_photo, from a kid's report
  checked_at    DATETIME         NULL,
  checked_by    BIGINT           NULL,                   -- profile
  updated_at    DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (family_id, item_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every answer, append-only. A mission's progress is read from here.
CREATE TABLE IF NOT EXISTS athena_readiness_check (
  id          BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  family_id   BIGINT           NOT NULL,
  item_key    VARCHAR(48)      NOT NULL,
  level       VARCHAR(8)       NULL,
  amount      INT UNSIGNED     NULL,
  working     INT UNSIGNED     NULL,
  profile_id  BIGINT           NOT NULL,
  via         VARCHAR(8)       NOT NULL,                 -- tap | chat | kid
  mission_id  BIGINT           NULL,
  photo_id    BIGINT           NULL,
  checked_at  DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_athena_readiness_check_item (family_id, item_key, checked_at),
  KEY ix_athena_readiness_check_mission (mission_id, profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Medicine by whatever label the person types. Never a dose.
CREATE TABLE IF NOT EXISTS athena_readiness_medicine (
  uuid         CHAR(36)     NOT NULL,
  family_id    BIGINT       NOT NULL,
  label        VARCHAR(80)  NOT NULL,
  runs_out_on  DATE         NULL,
  expires_on   DATE         NULL,
  updated_by   BIGINT       NOT NULL,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (uuid),
  KEY ix_athena_readiness_medicine_family (family_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
