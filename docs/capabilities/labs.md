---
id: labs
title: Lab results
summary: I keep your blood test results privately, read them from photos of a report for you to check, and show how each one moves over time.
where: Health → Labs, or by talking to me
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [recheck date, retest, lab results, my labs, blood test, blood work, bloodwork, cholesterol, ldl, hdl, apob, triglycerides, a1c, glucose result, liver enzymes, kidney function, lab report, add a lab result]
---

## What I can do

I keep your blood test results and follow each one across reports, with the
range the lab printed on that report. They're yours alone; nobody else in the
family sees them.

You can photograph a report, or use screenshots from your patient portal. I copy
what's printed onto a sheet beside the photo, and you check it. Nothing is saved
until you press **Save**. I mark what needs a look: a missing unit, a value that
would be very unusual, or something I couldn't read clearly.

By talking, you can ask what a result was or how it changed, and ask me to add,
fix or remove one result. I put that on a card and you approve it.

You can set a date to test again by, on the card or by telling me ("I want to
retest in March"). It stays on the Labs card until you save results from around
that date or later. I don't send a reminder.

## Where to find it

On the **Health** page, the **Labs** card shows your latest report and anything
outside the lab's range. **Add results** starts with photos.

**Set a recheck date**, beside it, offers 3 months, 6 months, a year or any day.
Once it's set, tap **Change** next to the date to move it or take it off.

**All results** on that card opens the Labs page:

- **Latest report**, with whatever was outside the lab's range, and **Add
  results**: take or choose photos, or **Or type them in**.
- Your tests in groups such as Arteries, Metabolism, Kidney and Liver, with the
  latest value, the lab's range and the change since the one before. Tap one for
  every result, with a chart once there are two.
- **Reports**: tap one to change it, or the bin to remove it. **Undo** shows at
  the top right after.

## When it doesn't work

- **A photo can't be read** — take it closer, flat and in good light, with the
  whole table in view, or use **Or type them in**.
- **"This page is from another date"** — add that report on its own.
- **"Your family needs to agree to share health data first"** — reading a photo
  sends it to an AI model. You can still type results in.
- **"Blood pressure and labs aren't set up on this server yet"** — the owner
  needs to apply the database migration.

## Limits

- Reading photos is new and hasn't been tried on many labs' reports, so check
  every number.
- Up to six pages at a time, as photos or screenshots. I can't open a PDF or
  sign in to a patient portal.
- A photo goes to the AI model I use for pictures, which can be Google's. It's
  read once and not kept. Crop out your name and address first if you'd rather.
- An early test, more than a month before your recheck date, leaves the date up.
- "In range" means that lab's printed range, not a target for you.
- I don't diagnose, or suggest starting, stopping or changing a medicine. Take
  questions about a result to your doctor.

## Under the hood

**Never sent to a model.**

- Screen: `../../../companion/src/components/Labs.tsx` (card, `/health/labs`), the check sheet in `../../../companion/src/components/LabSheet.tsx`, `../../../companion/src/components/HealthTrendChart.tsx`, page merging in `../../../companion/src/components/healthRecordMath.ts`, `../../../companion/src/api/healthRecords.ts`
- Backend: `src/services/labResults.js`, `src/services/labMarkers.js` (test names, units, plausible values), `src/services/labScan.js` (photo → draft, writes nothing), `src/controllers/healthRecords.js`
- Migration: `db/migrations/0141_labs_and_blood_pressure.up.sql` — `lab_report`, `lab_result`
- Routes (`src/routes/companion.js`): `GET|POST /api/v1/dashboard/health/labs`, `POST /labs/scan`, `PUT|DELETE /labs/:uuid`, `POST /labs/:uuid/restore`
- Recheck date (2026-12-26): `lab_recheck` (migration `0145_cardio_goal_and_lab_recheck`), `PUT /labs/recheck`, chat action `set_lab_recheck`. Shown only; no push.
- Chat (owner-authorized 2026-12-25): `add_lab_result`, `update_lab_result`, `remove_lab_result` in `src/services/actions/healthActions.js`, always asked, never standing; decided in `src/services/healthRecordsChat.js`. Read through `labResults.buildContext`.
- Tests: `src/services/labResults.test.js`, `src/services/labScan.test.js`, `src/services/healthRecordsChat.test.js`
- Notes: a scan needs `health_data` consent. Values and names are never logged, and memory extraction skips them. Flip to `live` once photos of several real reports have read correctly. Design: `docs/architecture/labs-and-blood-pressure.md`.
