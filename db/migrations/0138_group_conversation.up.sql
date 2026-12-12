-- =====================================================================
-- 0138_group_conversation.up.sql
-- Live conversation with several people in the room (owner, 2026-12-12).
--
-- One row per voice in one group conversation: the letter the browser gave
-- it, the name the person said, and the sentence in which they agreed. No
-- voiceprint is ever stored; the letters mean nothing once the conversation
-- is over. message.voice_id marks a saved line as that person's and not the
-- account owner's, so it is never learned as a fact about the owner.
-- =====================================================================
CREATE TABLE IF NOT EXISTS live_group_voice (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  group_uuid CHAR(36) NOT NULL,
  session_id INT NOT NULL,
  profile_id BIGINT NOT NULL,
  voice CHAR(1) NOT NULL,
  name VARCHAR(60) NULL,
  is_owner TINYINT(1) NOT NULL DEFAULT 0,
  is_child TINYINT(1) NOT NULL DEFAULT 0,
  agreed_at DATETIME(3) NULL,
  agreed_words VARCHAR(300) NULL,
  withdrawn_at DATETIME(3) NULL,
  learned_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_live_group_voice (group_uuid, voice),
  KEY idx_live_group_voice_learn (agreed_at, learned_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE message ADD COLUMN voice_id BIGINT UNSIGNED NULL, ALGORITHM=INSTANT;
