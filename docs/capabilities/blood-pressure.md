---
id: blood-pressure
title: Blood pressure log
summary: I keep your blood pressure readings privately, show your 7-day average and how it moves, and can walk you through measuring for a week with reminders.
where: Health → Blood Pressure, or by talking to me
status: live
surfaces: [companion]
audiences: [adult]
triggers: [blood pressure, log my blood pressure, systolic, diastolic, bp reading, my bp, hypertension, blood pressure average, blood pressure trend, measure for a week, remind me to check my blood pressure]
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

**Measure for a week** is the way to get an average a doctor can use: two
readings every morning and evening for 7 days. You pick the two times, and I
send your phone a notification at each one. Tapping it opens a guide: 5 minutes
of rest with a timer and a chime, the first reading, one more minute, the second
reading. If you've already measured I don't remind you. A missed session doesn't
start the week over, and the reminders stop when the week ends. Then you get the
week's average, mornings beside evenings, and **Show my doctor**, a page to
show or copy.

You can also say "remind me to check my blood pressure for a week at 7:30 and
8:30", change the times, or end it early. I ask first.

## Where to find it

On the **Health** page, the **Blood Pressure** card shows your average and
**Log a reading**. In the form, **Add a second reading** keeps two together, and
**More** has the arm and a note.

**History** on that card opens the Blood Pressure page:

- **Measure for a week** starts the week. While it runs, **Your week** shows
  what's done, **Measure now**, **Change times** and **End early**.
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

- **"Reminders can't reach your phone yet"** — phone notifications are off for
  your account, or no phone is signed in. The week still works without them.
- **Tapping a reminder only opens the app** — the phone needs the newest Athena app.

## Limits

- I don't read a cuff by Bluetooth or from a photo. You type the numbers or say them.
- I only remind you to measure during a week you started. I don't send alerts about a reading.
- A reading logged without a time doesn't tick off a session of the week.
- The page shows the last year.
- It's a record, not a diagnosis. I don't suggest starting, stopping or changing
  a medicine.

## Under the hood

**Never sent to a model.**

- Screen: `../../../companion/src/components/BloodPressure.tsx` (card, form, `/health/blood-pressure`), `../../../companion/src/components/BpWeek.tsx` (the week and the guide), `../../../companion/src/components/HealthTrendChart.tsx`, arithmetic in `../../../companion/src/components/healthRecordMath.ts`, `../../../companion/src/api/healthRecords.ts`
- Backend: `src/services/bloodPressure.js`, `src/services/pressureWeek.js` (the week; `fireDue` runs in `src/jobs/reminders.js` and `src/jobs/incidents.js`), `src/controllers/healthRecords.js`
- Migration: `db/migrations/0141_labs_and_blood_pressure.up.sql` — `blood_pressure_reading`; `db/migrations/0142_blood_pressure_week.up.sql` — `blood_pressure_week`
- Routes (`src/routes/companion.js`): `GET|POST /api/v1/dashboard/health/blood-pressure`, `PATCH|DELETE /dashboard/health/blood-pressure/:uuid` (one uuid per sitting), `GET|POST|DELETE /dashboard/health/blood-pressure/week`
- Chat (owner-authorized 2026-12-25): `log_blood_pressure`, `update_blood_pressure`, `remove_blood_pressure`, `start_blood_pressure_week`, `end_blood_pressure_week` in `src/services/actions/healthActions.js`, always asked, never standing; decided in `src/services/healthRecordsChat.js`. Read through `bloodPressure.buildContext`.
- Tests: `src/services/bloodPressure.test.js`, `src/services/healthRecordsChat.test.js`, `src/services/pressureWeek.test.js`
- Notes: a week's reminder is something the person set up, not initiative, so it arrives at the minute they chose, and its text never holds a number. The very-high words are fixed text in `bloodPressure.js`, never model-written. Memory extraction is told to skip these numbers. Design: `docs/architecture/labs-and-blood-pressure.md`.
