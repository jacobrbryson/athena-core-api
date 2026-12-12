---
id: symptom-log
title: Symptom log
summary: I keep a private history of your headaches, stomach trouble and other symptoms, with when they started and how bad they were.
where: by talking to me; no screen yet
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [symptom log, log a headache, my headache is gone, when did i last have, headache, migraine, constipation, sinus, log a symptom, my symptoms]
---

## What I can do

I keep a record of how you feel: what it was, how bad it was from 1 to 5, when
it started, when it ended or that it's still going, and a note. It's yours
alone; nobody else in the family sees it.

Tell me "log a bad headache, started at 2", and later "my headache's gone".
I put it on a card and you approve it, or allow "Log a symptom" once so I can do
it straight away. Ask me when you last had one, or to fix or remove one. It
works in chat, in live conversation and hands-free.

## Where to find it

Just tell me, or ask me. There's no screen for it yet.

## When it doesn't work

- **"The symptom log isn't set up on this server yet"** — the owner needs to
  apply its database migration.

## Limits

- When I answer questions I see the last 30 days. I can change one up to a year back.
- It's a record, not a diagnosis. I don't say what caused anything.
- It's separate from the family health watch, which the family shares. Someone
  else being sick goes there, not here.

## Under the hood

**Never sent to a model.**

- Backend: `src/services/symptomLog.js`, `src/controllers/symptomLog.js`
- Migration: `db/migrations/0137_symptom_log.up.sql` — `symptom_log`
- Routes (`src/routes/companion.js`): `GET|POST /api/v1/dashboard/health/symptoms`, `PATCH|DELETE /dashboard/health/symptoms/:uuid`
- Chat (owner-authorized 2026-12-12): `log_symptom`, `update_symptom` (both may be standing), `remove_symptom` in `src/services/actions/healthActions.js`, decided in `src/services/healthChat.js`. Read through `symptomLog.buildContext` (chat when `matches`; the live `health` source). Rows she writes have `source = 'chat'`.
- Tests: `src/services/symptomLog.test.js`, `src/services/healthChat.test.js`
- Notes: dates are the person's local dates, like `nutrition_entry.eaten_on`, so the two line up by day. `ended_on` NULL is ongoing; a POST with no end is over the same day unless `ongoing: true`. Kinds are plain strings in `KINDS`, so a new one needs no migration. Not built: a screen, and the correlation study, whose natural home is `src/services/research/`.
