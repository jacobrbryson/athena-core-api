-- Disliked foods (2026-12-17), beside the starred ones (0074).
--
-- One row per food a person doesn't want, on their own profile: an adult's,
-- or a child's (a parent keeps a child's food log on the child's own profile,
-- and the child can mark these from their kid Base). Provisions meal ideas
-- steer around them and food search marks them. Keyed by label per person,
-- so marking the same food twice is one row.

CREATE TABLE IF NOT EXISTS nutrition_dislike (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  profile_id BIGINT NOT NULL,
  label VARCHAR(120) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_nutrition_dislike_uuid (uuid),
  UNIQUE KEY uq_nutrition_dislike_label (profile_id, label)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
