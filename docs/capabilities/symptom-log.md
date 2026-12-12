---
id: symptom-log
title: Symptom log
summary: I keep a private history of your headaches, stomach trouble and other symptoms, with when they started and how bad they were.
where: not on a screen yet
status: planned
surfaces: [companion]
audiences: [adult]
triggers: [symptom log, log a headache, headache, migraine, constipation, sinus, log a symptom, my symptoms]
---

## What I can do

I keep a record of how you feel: what it was, how bad it was from 1 to 5, when
it started, when it ended or that it's still going, and a note. It's yours
alone; nobody else in the family sees it.

## Where to find it

There's no screen for it yet.

## When it doesn't work

- **"The symptom log isn't set up on this server yet"** — the owner needs to
  apply its database migration.

## Limits

- I can't log a symptom from a conversation yet.
- It's a record, not a diagnosis. I don't say what caused anything.
- It's separate from the family health watch, which the family shares.

## Under the hood

**Never sent to a model.**

- Backend: `src/services/symptomLog.js`, `src/controllers/symptomLog.js`
- Migration: `db/migrations/0137_symptom_log.up.sql` — `symptom_log`
- Routes (`src/routes/companion.js`): `GET|POST /api/v1/dashboard/health/symptoms`, `PATCH|DELETE /dashboard/health/symptoms/:uuid`
- Tests: `src/services/symptomLog.test.js`
- Notes: dates are the person's local dates, like `nutrition_entry.eaten_on`, so the two line up by day. `ended_on` NULL is ongoing; a POST with no end is over the same day unless `ongoing: true`. Kinds are plain strings in `KINDS`, so a new one needs no migration. Not built: a screen, a chat action (owner's call, action layer), and the correlation study, whose natural home is `src/services/research/`.
