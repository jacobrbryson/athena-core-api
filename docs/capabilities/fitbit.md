---
id: fitbit
title: Fitbit
summary: Once connected, I can see your sleep, steps, resting heart rate, HRV and workouts from a Fitbit or Pixel Watch.
where: the ⋯ menu (top right) → Connected apps → Fitbit → Connect
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [fitbit, pixel watch, google health, steps, step count, zone minutes, active minutes, wearable, smartwatch]
---

## What I can do

With your Fitbit or Pixel Watch connected I can see:

- **Sleep** — how long you slept, and your deep, REM and light sleep.
- **Heart** — resting heart rate and heart rate variability (HRV).
- **Movement** — steps and active zone minutes, day by day.
- **Overnight** — blood oxygen and breathing rate.
- **Workouts** — what you did, for how long, average heart rate and calories.

Ask "how did I sleep?" or "how many steps have I been getting?" and I answer
from the real numbers. If the Fitbit is your only wearable, the Health page and
the Home page's health tile show it too.

The **Research** studies that compare your nights (bedroom temperature, food)
work from a Fitbit too, on HRV or hours asleep.

## Where to find it

The **⋯ menu in the top right corner** → **Connected apps** → the **Fitbit** row
→ **Connect**.

It's health data, so the first time you'll be asked to agree to sharing health
data with me. Then Google's own page opens. Pick the Google account your watch
uses, which may not be the one you sign in here with, and leave every box
ticked: each one is something I can't see without it.

The numbers are on the **Health** page. **Disconnect** in the same row deletes
the credential here. To withdraw Google's side as well, use your Google
Account's third-party connections page. That page removes everything Athena has
from that Google account, so Gmail and Calendar go with it if they're on the
same one.

## When it doesn't work

- **"Not connected."** It was never linked, or the link was withdrawn. Connect
  from the same row.
- **It stopped after you disconnected Google.** Google treats everything you've
  given me from one account as a single approval, so "Disconnect all" on the
  Google card ends the Fitbit too if it's on that account. Reconnect it.
- **It's connected but everything is blank.** Google has no data for the account
  you picked. Usually it isn't the one your watch uses: check the account in
  the Google Health app, then **Disconnect** here and connect that one. If it is
  the right account, open the app and let the watch sync.
- **"Account not linked."** The Google account you picked has no Fitbit or
  Google Health data. Open the Google Health app on your phone, check which
  account it uses, and connect that one.
- **One thing is missing and the rest is fine.** A box was probably unticked on
  Google's page. Reconnect and leave them all ticked.
- **Today looks empty or behind.** I read what your watch has synced. Open the
  Google Health app and let it sync. I also keep what I read for up to an hour
  (fifteen minutes for steps and workouts).

## Limits

- Read-only. I can't log, change or start anything on the watch.
- There's no readiness, recovery, strain or sleep score, because Google doesn't
  share one. I won't make one up.
- The Health page covers the last two weeks; in chat I can go back up to thirty
  days, and the Research studies read sixty. I don't keep a copy of the history.
- Workouts from a Fitbit don't appear on the **Workouts** page and don't tick
  off training sessions by themselves. Mark those yourself.
- If you have both a WHOOP and a Fitbit connected, the Health page stays with
  WHOOP, and I can use both in chat.
- The old Fitbit sign-in is gone. Your Fitbit has to be on a Google account.
- For adults only.

## Under the hood

- Connector: `../../src/services/connectors/fitbit.js` — Google Health API v4
  (`https://health.googleapis.com/v4`), which replaced the Fitbit Web API
  (turned off November 2026). Sleep, exercise and the daily types use
  `dataPoints:reconcile` with a civil-date `filter` (only `>=`, `<`, `AND`);
  steps and active zone minutes use `POST dataPoints:dailyRollUp`. int64s are
  strings. Field names come from Google's discovery document
  (`https://health.googleapis.com/$discovery/rest?version=v4`).
- A day with no rollup value is "not worn" and stays null, never zero. A sleep
  with no `summary` is still processing and is skipped.
- `../../src/services/connectors/http.js`: `READ_POSTS` marks `dailyRollUp` as a
  read, so it's cached and doesn't fence the cache the way a write does.
- Descriptor: `fitbit` in `../../src/services/connectors/registry.js`. Uses the
  Google OAuth client but is **not** in the `google` group: health scopes stay
  off the sign-in consent screen, and it needs `health_data` consent. Callback:
  `<PUBLIC_API_BASE_URL>/integrations/fitbit/callback`.
- `revokeUrl` is null on purpose: revoking a Google token ends the person's
  whole grant to the client, Gmail and Calendar included.
- Which wearable answers: `forTheirWearable()` in
  `../../src/services/connectors/context.js` sends shared health questions to
  whichever of WHOOP and Fitbit is linked, and drops an unlinked one unless it
  was named.
- Also: the `fitbit` source in `../../src/services/needs.js` and
  `../../src/services/toolIntent.js`; the `fitbit` section of
  `GET /api/v1/dashboard` (`../../src/services/dashboard.js`), behind
  `health_data` consent.
- Frontend: `../../../companion/src/components/FitbitHealth.tsx`, used by
  `Dashboard.tsx` only when WHOOP isn't linked. Preview in the mock with
  `localStorage.mock_wearable = 'fitbit'` (or `'none'`).
- Setup (owner): enable the Google Health API on the project, add the three
  `googlehealth.*.readonly` scopes to the consent screen, register the callback
  on the OAuth client. See section 2 of the workspace `SECURITY_SETUP.md`.
- Studies: `nightHistory()` (60 days of sleep and HRV) through
  `../../src/services/wearableNights.js`; see `research.md`.
- Not wired: webhooks, `athena_workout` history, training auto-ticks, the
  Guardian Engine's morning read and the low-recovery nudge (all WHOOP-only).
- Tests: `../../src/services/connectors/fitbit.test.js`,
  `../../src/services/dashboard.test.js`.
- `partial` until it has been read from a real account.
