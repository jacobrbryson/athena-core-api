-- =====================================================================
-- 0149_pc_sync.up.sql
-- Two-way sync with a linked Windows PC (owner, 2026-12-27).
-- See docs/architecture/athena-windows-sync.md in the workspace, section 5.
--
-- Chats themselves live in `message`, like any others. These two tables only
-- say which of them came from a PC, and when a person forgot everything.
-- Conventions match 0001-0148: no enforced FKs.
-- =====================================================================

-- One row per chat turn a PC sent. Its messages have the event keys
-- pc:<profile_id>:<uuid>:h and :a, which is what stops a turn arriving twice.
CREATE TABLE IF NOT EXISTS athena_pc_turn (
  profile_id   BIGINT            NOT NULL,
  uuid         CHAR(36)          NOT NULL,   -- made on the PC when it was said
  device_id    BIGINT UNSIGNED   NOT NULL,   -- so it isn't sent back to that PC
  said_at      DATETIME          NOT NULL,
  received_at  DATETIME          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  learned_at   DATETIME          NULL,       -- memory extraction has read it
  tries        TINYINT UNSIGNED  NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, uuid),
  KEY ix_athena_pc_turn_received (profile_id, received_at),
  KEY ix_athena_pc_turn_learned (profile_id, learned_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- The last time someone chose Forget everything, everywhere. A PC that was
-- offline then drops what it still holds from before this, and can't send it.
CREATE TABLE IF NOT EXISTS athena_pc_forget (
  profile_id   BIGINT    NOT NULL,
  forgot_at    DATETIME  NOT NULL,
  PRIMARY KEY (profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
