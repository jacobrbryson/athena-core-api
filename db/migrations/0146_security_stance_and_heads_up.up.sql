-- =====================================================================
-- 0146_security_stance_and_heads_up.up.sql
-- Two features built together (owner, 2026-12-26):
--   * Security stances, version 1: Home / Elevated / Locked Up / LOCK DOWN,
--     with the household safety check-in LOCK DOWN opens.
--   * Heads-up alerts: one message when separate warnings add up.
-- See docs/architecture/security-stances.md (Version 1) and
-- docs/architecture/heads-up-alerts.md.
--
-- Conventions match 0001-0145: no enforced FKs.
-- =====================================================================

-- The household's stance now (single row, id = 1). `version` moves by one on
-- every change, so two approvals at once can't both win.
CREATE TABLE IF NOT EXISTS athena_security_stance (
  id                    TINYINT UNSIGNED NOT NULL,
  stance                VARCHAR(16)      NOT NULL DEFAULT 'home',  -- home | elevated | locked_up | lock_down
  version               INT UNSIGNED     NOT NULL DEFAULT 0,
  set_by                BIGINT           NULL,
  set_at                DATETIME         NULL,
  reason                VARCHAR(200)     NULL,
  planned_end           DATETIME         NULL,                     -- when to ask about lowering it; it never lowers itself
  planned_end_asked_at  DATETIME         NULL,
  entry_check_pending   TINYINT(1)       NOT NULL DEFAULT 0,       -- the garage check owed for entering a higher stance
  last_checked_at       DATETIME         NULL,
  updated_at            DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO athena_security_stance (id) VALUES (1);

-- Every change, append-only.
CREATE TABLE IF NOT EXISTS athena_security_stance_change (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  version      INT UNSIGNED    NOT NULL,
  from_stance  VARCHAR(16)     NOT NULL,
  to_stance    VARCHAR(16)     NOT NULL,
  changed_by   BIGINT          NOT NULL,
  reason       VARCHAR(200)    NULL,
  planned_end  DATETIME        NULL,
  action_uuid  CHAR(36)        NULL,                               -- the approval (athena_action)
  changed_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_athena_security_stance_change (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- When a person last proved who they are by signing in, recorded from their
-- signed session when they ask to leave LOCK DOWN. Read once, then removed.
CREATE TABLE IF NOT EXISTS athena_security_stance_proof (
  profile_id    BIGINT   NOT NULL,
  signed_in_at  DATETIME NOT NULL,
  PRIMARY KEY (profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Devices found offline while the stance is above Home, so each one is told
-- once and its return is told too. Cleared when the stance changes.
CREATE TABLE IF NOT EXISTS athena_security_device_state (
  device_key  VARCHAR(190) NOT NULL,
  label       VARCHAR(160) NOT NULL,
  since       DATETIME     NOT NULL,
  PRIMARY KEY (device_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- "I'm safe / I need help". Opened by LOCK DOWN now; `kind` leaves room for
-- the family rally plan. One open check-in per family (open_key).
CREATE TABLE IF NOT EXISTS athena_safety_checkin (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid        CHAR(36)        NOT NULL,
  family_id   BIGINT          NOT NULL,
  kind        VARCHAR(16)     NOT NULL,                            -- lock_down
  open_key    VARCHAR(32)     NULL,                                -- family id while open, NULL once closed
  opened_by   BIGINT          NOT NULL,
  opened_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at   DATETIME        NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_athena_safety_checkin_uuid (uuid),
  UNIQUE KEY uq_athena_safety_checkin_open (open_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every answer, append-only: "I'm safe" after "I need help" keeps both.
CREATE TABLE IF NOT EXISTS athena_safety_checkin_reply (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  checkin_id  BIGINT UNSIGNED NOT NULL,
  profile_id  BIGINT          NOT NULL,
  status      VARCHAR(8)      NOT NULL,                            -- safe | help
  replied_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_athena_safety_checkin_reply (checkin_id, profile_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- "Not now" on something Athena offered. It quiets that offer only, never an alert.
CREATE TABLE IF NOT EXISTS athena_feature_offer (
  profile_id   BIGINT       NOT NULL,
  topic        VARCHAR(24)  NOT NULL,                              -- stance | heads_up
  offer_key    VARCHAR(120) NOT NULL,
  declined_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (profile_id, topic, offer_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- No row means off: an adult turns heads-up alerts on for themselves.
CREATE TABLE IF NOT EXISTS athena_heads_up_pref (
  profile_id   BIGINT       NOT NULL,
  enabled      TINYINT(1)   NOT NULL DEFAULT 0,
  action_uuid  CHAR(36)     NULL,
  changed_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per situation: its updates and its all-clear belong to the same row.
CREATE TABLE IF NOT EXISTS athena_heads_up_situation (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid         CHAR(36)        NOT NULL,
  profile_id   BIGINT          NOT NULL,
  open_key     VARCHAR(8)      NULL,                               -- 'open' while live, NULL once closed
  level        VARCHAR(8)      NOT NULL,                           -- yellow | orange
  revision     INT UNSIGNED    NOT NULL DEFAULT 1,
  signals      JSON            NOT NULL,
  unchecked    JSON            NULL,
  deadline     DATETIME        NULL,
  text         VARCHAR(500)    NOT NULL,
  got_it_at    DATETIME        NULL,
  muted_at     DATETIME        NULL,                               -- this situation only
  feedback     VARCHAR(16)     NULL,                               -- not_useful
  opened_at    DATETIME        NOT NULL,
  updated_at   DATETIME        NOT NULL,
  closed_at    DATETIME        NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_athena_heads_up_uuid (uuid),
  UNIQUE KEY uq_athena_heads_up_open (profile_id, open_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
