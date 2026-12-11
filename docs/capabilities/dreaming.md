---
id: dreaming
title: Dreaming (switched off)
summary: My nightly dreaming is switched off for now — no dreams, no dream questions, and no Dreams screens in the app.
where: nowhere in the app right now; the owner turned it off on 2026-12-10
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [dream, dreams, dreaming, dreamt, last night, dream journal, question from your dreaming]
---

## What I can do

Nothing, at the moment. I used to dream each night: go back over what I'd
remembered, give it structure in tables of my own, tell the night as a dream
with a painting, and save up questions to ask you. The owner switched it off on
2026-12-10 because it wasn't adding enough for what it cost, and may bring it
back later.

So I don't dream, I have no last-night's dream to tell you about, and I'm not
holding any questions from dreaming. If you ask "what did you dream?", the
honest answer is that dreaming is turned off right now.

What you tell me is still remembered as facts the usual way (⋯ menu →
Memories), and I can still answer from those.

## Where to find it

- Nowhere. The Dreams card on Home, the Dreams node in Home's header, the
  System → Dreams tab and Overview panel, the phone menu's Dreams entry, and
  dreaming's questions in the Notifications bell were all removed.

## When it doesn't work

- **Someone remembers a Dreams page or a question I asked after dreaming.**
  That was before 2026-12-10. Questions still waiting then were retired, not
  answered.

## Limits

- Turning it back on is the owner's decision (`ATHENA_DREAMING=on` on the
  nightly job and the service), and the app's Dreams screens would have to be
  rebuilt — they were removed, not hidden.
- Old dreams age out of the log after 30 days; what I built in my own database
  stays where it was but is no longer read in conversation.

## Under the hood

**Never sent to a model.**

- Switch: `enabled()` in `src/services/dreams/index.js` — off unless
  `ATHENA_DREAMING=on`. Off means `src/jobs/nightly.js` skips the dream and its
  tidy retires every pending question (`retirePending()` in
  `src/services/dreams/questions.js`); `src/controllers/gemini.js` skips the
  dreams prompt block; `src/services/live/sources.js` skips the latest dream and
  questions. The `/api/v1/dreams` routes are still served (read-only), with no
  UI calling them.

- Nightly: `src/services/dreams/dream.js` (rounds, prompt, audit), run from
  `src/jobs/nightly.js` (`npm run dream` for just the dream).
- Her database: `src/services/dreams/mind.js` — own MySQL user on
  `athena_mind` only (`db/mind-setup.js`); `_fact` / `_clarification` /
  `_contact` mirror (`_contact` from `src/services/connectors/googleContacts.js`,
  adults with an active Contacts link only; sources cite `c:<contact_id>`);
  guard drops tables lacking `_profile_id` / `_sources`; purge deletes rows
  whose sources were forgotten.
- Chat: `src/services/dreams/recall.js` (catalog-driven, code-built,
  `_profile_id`-filtered reads), wired in `src/controllers/gemini.js`.
- Questions: `src/services/dreams/questions.js`; answered in chat via the
  optional `answered_question` reply field (`answerFromChat`, scoped to the
  person's own pending rows, then a `dashboardUpdated` push); initiative trigger
  `dream_question` in `src/services/initiative/triggers.js`.
- Log: `athena_dream` (incl. `narrative`), `athena_dream_step`,
  `athena_dream_question` (migration `db/migrations/0046_athena_dreams.up.sql`);
  `npm run dreams`. Narrative: `narrate()` in `dream.js`, fed only the
  redacted digest (`src/services/dreams/redact.js`), a setting from
  `DREAM_WORLDS` chosen by `pickWorld()` (stable per date, never one of the
  last five nights', stored as `stats.world`), and the last five narratives so
  it doesn't repeat them.
- Models: task `dream` → ChatGPT (`OPENAI_DREAM_MODEL`, gpt-5.6-luna), falling
  back to the `review` chain (Gemini) per night, noted in the log; `think()`
  in `dream.js`. Strict schemas: `toStrictSchema()` in
  `src/services/llm/adapters/openaiCompat.js`.
- Picture: `src/services/dreams/image.js` — `OPENAI_IMAGE_MODEL` (gpt-image-2)
  from the narrative only, in a per-night medium (`MEDIA`), saved to the private `athena-dreams` bucket
  (`ATHENA_DREAM_BUCKET`, 30-day lifecycle), `athena_dream.image_path`
  (migration `0047_dream_image`), streamed by `GET /api/v1/dreams/:uuid/image`.
- API: `src/controllers/dreams.js`, `src/services/dreams/log.js` —
  `GET /api/v1/dreams`, `/dreams/latest`, `/dreams/questions`, `/dreams/:uuid`.
- Companion: none — the Dreams card, page, System tab and bell questions were
  removed on 2026-12-10 (recover them from the companion repo's history).
- Deploy: `../../../deploy/scripts/setup-athena-mind.sh`.
- Architecture: `../../../docs/architecture/dreaming.md`. Tests:
  `src/services/dreams/dreams.test.js`.
