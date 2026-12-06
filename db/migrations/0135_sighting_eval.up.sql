-- =====================================================================
-- 0135_sighting_eval.up.sql
-- The yardstick for rebuilding camera recognition (owner approved phase 0 of
-- docs/architecture/sightings-v2.md, 2026-12-06: "Approve, start phase 0").
--
-- One row per camera frame the owner has labelled by hand: who was really
-- in it (gallery subjects), how many people weren't in the gallery, and how
-- many nobody could make out. `baseline` freezes what the production model
-- logged for that frame at labelling time, so today's recognition and the
-- local engine (phase 1) are scored against the same answers.
--
-- Retention: unlike the sightings log (30 days), labelled frames are kept
-- until the owner deletes them (one at a time or all at once from the
-- Security tab) or removes a gallery subject they mention — the frame is
-- copied to gs://<security bucket>/sightings-eval/ so the nightly prune
-- doesn't take it. Visible only to EUFY_AUTHORIZED_PROFILE_IDS adults.
-- =====================================================================
CREATE TABLE IF NOT EXISTS athena_sighting_eval (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  uuid             CHAR(36)        NOT NULL,
  source_frame_uri VARCHAR(512)    NOT NULL,  -- the log's frame (pruned after 30 days)
  frame_uri        VARCHAR(512)    NOT NULL,  -- the kept copy under sightings-eval/
  device_serial    VARCHAR(40)     NOT NULL,
  device_name      VARCHAR(120)    NULL,
  seen_at          DATETIME(3)     NOT NULL,
  baseline         JSON            NOT NULL,  -- [{label, kind, subjectId, confidence, where}]
  truth            JSON            NOT NULL,  -- {subjects: [uuid], outsiders: n, unclear: n}
  labelled_by      BIGINT          NOT NULL,
  labelled_at      DATETIME(3)     NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_athena_sighting_eval_uuid (uuid),
  UNIQUE KEY uq_athena_sighting_eval_source (source_frame_uri)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
