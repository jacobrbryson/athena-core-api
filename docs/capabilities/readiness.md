---
id: readiness
title: Readiness board (and The Ready Keepers)
summary: I keep a short list of what you'd need if the power went out, like water, gas and CO alarms, colored by what needs attention; kids can help count.
where: Dashboard → the Readiness line under the top tiles, or Dashboard → House; kids — Base → Your move → "Start counting"
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [readiness, ready board, power outage, power goes out, lights go out, emergency supplies, supplies, flashlights, drinking water, first aid kit, co alarm, co alarms, carbon monoxide, backup heat, cash at home, shelf food, blankets, storm prep, are we ready, ready keepers]
---

## What I can do

I keep one small board that answers: if the power went out tonight, what would
you be short of? It covers gas in the car, cash at home, medicine, batteries,
backup heat, carbon monoxide alarms, drinking water, flashlights, first aid
kits, shelf food and warm blankets. You can add your own items and hide the
ones that don't apply.

Each item is marked Ready, Do soon, Needs attention or Check it, with the
reason and who checked it last. The line on your dashboard takes the color of
the worst one. Answers go stale: an old one turns to "Check again" instead of
staying green. Backup heat can't show as ready until the carbon monoxide alarms
have been tested.

You can tap an answer, type a count, set your own goal for a count, add a
medicine's run-out or expiry date, or use **Check everything** to walk through
the list in one go. Low supplies have an **Add to grocery list** button.

You can also just tell me, such as "I tested the CO alarms" or "we have six
gallons of water". I show a card for you to approve every time before I change
the board. Medicine dates are only changed on the board itself.

**The Ready Keepers** is a Guardians mission where each kid counts a share of
the supplies on their own tablet, with a photo if they like. Their numbers go on
the board right away with their name, and any adult can correct them. Kids only
see the things they're counting: never cash, medicine, gas, heat or the alarms.

## Where to find it

- **The line:** Dashboard, Optimized view, just under the top tiles. Tap it to
  open the whole board.
- **The board on the page:** Dashboard → **House**.
- **A kid:** once a grown-up has approved the mission and pressed Go, it's in
  **Your move** on Base: tap "I'm on it!", then **Start counting**.

## When it doesn't work

- **No Readiness line at all:** the board couldn't be read. Open Dashboard →
  House, which says so and has a Retry.
- **Gas says "Not checked":** no connected car of yours has reported its fuel
  lately. Tap an answer instead.
- **A kid sees no mission:** it hasn't been approved and started, or it finished
  more than 30 days ago.

## Limits

- Apart from gas, I only know what someone tells me. I can't sense an alarm or
  count a shelf, and I don't guess from what you've bought.
- I send no alerts about this board. It only changes color.
- Cash is only "enough, some or none". I never keep an amount or where it is.
- I don't ask for or keep doses.
- Only the adults in the family can see the board.
- Gas uses the cars connected by the person looking, so two adults can see
  different gas.

## Under the hood

- Rules (items, colors, fading, goals): `src/services/readiness/rules.js`; reads
  and writes: `src/services/readiness/index.js`; tests beside them.
- Tables: `db/migrations/0148_readiness.up.sql`. `athena_readiness_check` is
  append-only.
- Routes: `/api/v1/dashboard/readiness*` in `src/routes/companion.js`, handled by
  `src/controllers/readiness.js`.
- Chat: `update_readiness` in `src/services/actions/readinessActions.js`,
  authorized by the owner 2026-12-27, never eligible for a standing approval.
- Mission: `src/services/guardianMissions/readiness.js` (kids' items, Athena's
  authored lines), routes `/api/v1/guardian-missions/kid/readiness*`; plan in
  `scripts/draftReadyKeepers.js`.
- Companion: `../../../companion/src/components/Readiness.tsx`,
  `../../../companion/src/components/KeepersQuest.tsx`.
- Design: `docs/architecture/readiness-board.md`.
