---
id: blood-pressure
title: Blood pressure log
summary: I keep your blood pressure readings privately and show your 7-day average and how it moves over time.
where: Health → Blood Pressure, or by talking to me
status: live
surfaces: [companion]
audiences: [adult]
triggers: [blood pressure, log my blood pressure, systolic, diastolic, bp reading, my bp, hypertension, blood pressure average, blood pressure trend]
---

## What I can do

I keep your blood pressure readings: the two numbers, your pulse if you have it,
when you took them, which arm, and a note. They're yours alone; nobody else in
the family sees them.

Tell me "log 118 over 76, pulse 60". I put it on a card and save it when you
approve. Give me two readings from the same sitting and I keep them together and
average them. Ask me what your average is, or to fix or remove one.

I go by your average over 7 days, not one number, and I only say which range it
falls in once you've logged on at least three different days.

If a reading is very high (180 or more on top, or 120 or more on the bottom), I
tell you right away to rest, measure again, and when to call your doctor or 911.

## Where to find it

On the **Health** page, the **Blood Pressure** card shows your average and
**Log a reading**. In the form, **Add a second reading** keeps two together, and
**More** has the arm and a note.

**History** on that card opens the Blood Pressure page:

- **Trend** over the last 30 days, 90 days or year, once you've measured twice.
  Dots are each time you measured; the line is the 7-day average, with gaps
  where there weren't enough days.
- This period against the one before, and before noon against after noon, once
  there's something on both sides.
- **History**: tap a reading to change it, or the bin to remove it. **Undo**
  shows at the top right after.

## When it doesn't work

- **"Blood pressure and labs aren't set up on this server yet"** — the owner
  needs to apply the database migration.

## Limits

- I don't read a cuff by Bluetooth or from a photo. You type the numbers or say them.
- I don't remind you to measure or send alerts about a reading.
- The page shows the last year.
- It's a record, not a diagnosis. I don't suggest starting, stopping or changing
  a medicine.

## Under the hood

**Never sent to a model.**

- Screen: `../../../companion/src/components/BloodPressure.tsx` (card, form, `/health/blood-pressure`), `../../../companion/src/components/HealthTrendChart.tsx`, arithmetic in `../../../companion/src/components/healthRecordMath.ts`, `../../../companion/src/api/healthRecords.ts`
- Backend: `src/services/bloodPressure.js`, `src/controllers/healthRecords.js`
- Migration: `db/migrations/0141_labs_and_blood_pressure.up.sql` — `blood_pressure_reading`
- Routes (`src/routes/companion.js`): `GET|POST /api/v1/dashboard/health/blood-pressure`, `PATCH|DELETE /dashboard/health/blood-pressure/:uuid` (one uuid per sitting)
- Chat (owner-authorized 2026-12-25): `log_blood_pressure`, `update_blood_pressure`, `remove_blood_pressure` in `src/services/actions/healthActions.js`, always asked, never standing; decided in `src/services/healthRecordsChat.js`. Read through `bloodPressure.buildContext`.
- Tests: `src/services/bloodPressure.test.js`, `src/services/healthRecordsChat.test.js`
- Notes: the very-high words are fixed text in `bloodPressure.js`, never model-written. Memory extraction is told to skip these numbers. Design: `docs/architecture/labs-and-blood-pressure.md`.
