-- =====================================================================
-- 0131_chat_images.up.sql
-- Images in chat (owner, 2026-11-30): attach screenshots and photos to a
-- message, and have Athena make or edit images with OpenAI's models. The
-- bytes live in a private bucket (services/chatImages/store.js); these rows
-- are the only way to them.
-- ---------------------------------------------------------------------
-- athena_chat_image — one row per image.
--   kind       — 'upload' (a person attached it), 'made' (Athena made it) or
--                'mask' (the painted selection for an edit; never shown).
--   status     — 'ready', 'working', 'failed'. deleted_at set = the bytes are
--                gone and only the tombstone remains in the transcript.
--   uri        — gs:// path. Never leaves the server.
--   preview_uri— the latest partial picture while one is being made.
--   job        — JSON: what to make ({brief, said, inputs, mask, shape,
--                quality, background}), so a failed one can be retried.
--   started_at — when the current attempt began; an old 'working' row is a
--                process that died and reads as failed.
-- athena_chat_image_message — which messages show which images. An image can
--   be used again in a later message, so it is not a column on the image.
-- Referenced profile / session / message columns carry no FK, matching the
-- rest of the schema.
-- =====================================================================
CREATE TABLE IF NOT EXISTS athena_chat_image (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  uuid CHAR(36) NOT NULL,
  profile_id BIGINT NOT NULL,
  kind VARCHAR(12) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'ready',
  mime VARCHAR(32) NULL,
  width INT UNSIGNED NULL,
  height INT UNSIGNED NULL,
  bytes INT UNSIGNED NULL,
  name VARCHAR(160) NULL,
  uri VARCHAR(512) NULL,
  preview_uri VARCHAR(512) NULL,
  job JSON NULL,
  revised_prompt TEXT NULL,
  model VARCHAR(80) NULL,
  token_usage JSON NULL,
  error VARCHAR(400) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  started_at DATETIME(3) NULL,
  finished_at DATETIME(3) NULL,
  deleted_at DATETIME(3) NULL,
  UNIQUE KEY uq_chat_image_uuid (uuid),
  KEY idx_chat_image_profile (profile_id, kind, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS athena_chat_image_message (
  message_uuid VARCHAR(45) NOT NULL,
  image_uuid CHAR(36) NOT NULL,
  position TINYINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (message_uuid, image_uuid),
  KEY idx_chat_image_message_image (image_uuid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
