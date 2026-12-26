---
id: heads-up-alerts
title: Heads-up alerts
summary: When separate warnings start adding up, I can send you one message that connects them and says what's worth doing in time. Off until you turn it on.
where: ask me, or Properties → Security → Heads-up alerts
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [heads up, heads-up, heads up alerts, warn me, stacking up, adding up, early warning, warnings together, rough night]
---

## What I can do

When at least two different kinds of warning are active for home within the same two days, I send one message: why, what's worth doing before it starts, and what I couldn't check. The kinds are weather warnings, the house (a suspected outage, or heating and cooling that isn't keeping up), serious 911 calls near home, official notices such as closures and curfews, low gas in a connected car, and unknown people or vehicles on camera while the house is Locked Up. At least one has to be something happening outside; low gas alone never counts. Three kinds, or two with a severe event already under way, are marked urgent.

I update that same situation when a new kind of warning joins, it becomes urgent, or it's expected sooner, and I send one all-clear at the end. These come on top of your other alerts and never replace or hold one back.

## Where to find it

Ask me: "turn on heads-up alerts" or "are heads-up alerts on?" I show an approval and it's done. The switch is also on Properties → Security. When it's off and I would have sent one, I may offer it on Home or in conversation, never as a phone notification. Say Not now and I don't offer again for 30 days; asking always works.

An open heads-up shows on Home with Got it, Not useful and Mute this one. Muting covers that situation only.

## When it doesn't work

If nothing reaches your phone, turn on notifications in the ⋯ menu → Initiative; heads-ups still show on Home. Official notices only count if you've added your county or town's page under News. Weather and 911 calls need a home address saved in your places.

## Limits

I'm not an emergency service and can miss things: official warnings and 911 come first. Phone messages wait for your quiet hours to end, even urgent ones; your storm and 911 alerts keep their own rules. It needs a connection, so it's most useful before a storm. Official notices are found by the words in their headlines, so an unusual one can be missed or an old one counted. The only supply I can see is car gas, not heater fuel or medicine.

## Under the hood

- Backend: `src/services/headsUp/index.js`, `src/services/headsUp/rules.js`, `src/services/headsUp/signals.js`, `src/services/headsUp/store.js`, `src/services/heldNudge.js`
- Runs in `src/jobs/incidents.js` (no new schedule); no model decides or words anything
- Action: `set_heads_up_alerts` in `src/services/actions/securityActions.js` (owner-authorized 2026-12-26; never standing)
- Routes: `src/controllers/securityStance.js`
- Frontend: `../../../companion/src/components/HouseWatch.tsx`
- Migration: `db/migrations/0146_security_stance_and_heads_up.up.sql`
- Tests: `src/services/headsUp/headsUp.test.js`
- Known gap: `src/services/pulsepoint/nws.js` drops alerts the weather service grades Minor or Unknown, which some civil emergency messages are.
- Design: `docs/architecture/heads-up-alerts.md`
