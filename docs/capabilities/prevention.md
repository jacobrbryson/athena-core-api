---
id: prevention
title: Prevention checklist
summary: I keep a private checklist of the vaccines and screenings that fit your age, what you've had, and what's due.
where: Health → Prevention, or by talking to me
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [prevention, prevention checklist, vaccine, vaccines, vaccination, flu shot, tetanus shot, booster, shingles shot, hepatitis b, screening, screenings, colonoscopy, mammogram, checkup, what am i due for, am i due, preventive care]
---

## What I can do

I keep a checklist of the vaccines and screenings US guidelines recommend for
someone your age: what to do now, what's worth asking your doctor about, what
you're up to date on, and what's coming later. It's yours alone; nobody else in
the family sees it.

Blood pressure readings and lab results you've saved count by themselves, so a
cholesterol test you've entered is already ticked. For everything else, tell me
when you had it and I work out when the next one is due.

By talking, you can ask what you're due for, and tell me "I got my flu shot
today" or "my last tetanus shot was in 2019". I put that on a card and you
approve it.

## Where to find it

On the **Health** page, the **Prevention** card shows how many are left to do
and the first few. The first time, **Set it up** asks which screenings to show
(men's, women's or both), and your birth year if I don't have your birthday.

**Checklist** on that card opens the page, in five groups: **To do**, **Ask your
doctor**, **Up to date**, **Coming later** and **Not for me**. Tap one to see
why it matters and who recommends it, enter when you had it, or press **Not for
me**. **Clear** takes back a date you entered.

## When it doesn't work

- **Something you've had is under To do** — I only know what you've told me. Tap
  it and give the date; a close guess is fine.
- **You had a one-time vaccine but don't know when** — tick **I've had it, but I
  don't know when**.
- **A screening is missing** — it may not apply at your age, or it's one of the
  men's or women's ones. **Change which screenings I see** is at the bottom.
- **"The prevention checklist isn't set up on this server yet"** — the owner
  needs to apply the database migration.

## Limits

- It's for adults at ordinary risk. A condition, a medicine or your family's
  history can change what you need; go over it with your doctor.
- I don't remind you when something comes due, and I can't book it.
- I don't read pharmacy, clinic or state vaccine records.
- The guidelines are written into me and were last checked in December 2026.
  US groups disagreed on some vaccines that year; where they do, it's under
  **Ask your doctor**.

## Under the hood

**Never sent to a model.**

- Screen: `../../../companion/src/components/Prevention.tsx` (card, `/health/prevention`), `../../../companion/src/api/healthRecords.ts`
- Backend: `src/services/preventionCatalog.js` (what, for whom, how often, with its sources; recheck yearly), `src/services/prevention.js`, `src/controllers/prevention.js`
- Migration: `db/migrations/0144_prevention.up.sql` — `prevention_record`, `prevention_setup`
- Routes (`src/routes/companion.js`): `GET /api/v1/dashboard/health/prevention`, `PUT /prevention/setup`, `PUT|DELETE /prevention/items/:item`; each answers with the whole list
- Chat (owner's rule 2026-12-12): `update_prevention_item` in `src/services/actions/healthActions.js`, always asked, never standing; decided in `src/services/preventionChat.js`. Read through `prevention.buildContext`.
- Tests: `src/services/prevention.test.js`
- Notes: age comes from `profile.birthday`, else the birth year given at setup. Blood pressure, cholesterol, Lp(a) and blood sugar are read from `blood_pressure_reading` and `lab_result`. Nothing recorded is "no date yet", never "overdue".
