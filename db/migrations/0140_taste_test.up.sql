-- The Taste Test mission (2026-12-17): Thomas and Skylar each go through 100
-- foods (src/config/tasteFoods.js) and say how much they like each one, 1-5,
-- or that they've never had it and want to try it, or never had it.
--
-- On the kid's own profile, like their food log (0139). One row per food per
-- kid; answering again changes it. A 1 also lands on their disliked foods and
-- a 4-5 counts as a love for meal ideas (services/guardianMissions/taste.js).
-- mission_id says which mission it was answered under; NULL after it ends.

CREATE TABLE IF NOT EXISTS athena_food_rating (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  profile_id BIGINT NOT NULL,
  food_key VARCHAR(40) NOT NULL,
  -- 1..5 when they've had it; NULL when they haven't.
  rating TINYINT UNSIGNED NULL,
  -- 'rated' | 'want_to_try' | 'never'
  answer VARCHAR(12) NOT NULL,
  mission_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_food_rating (profile_id, food_key),
  KEY idx_food_rating_mission (mission_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
