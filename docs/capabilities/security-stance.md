---
id: security-stance
title: Security stance
summary: I can set how watchful the house is (Home, Elevated, Locked Up, LOCK DOWN), always with your approval, and check on everyone during a lock down.
where: Properties → Security → Change stance (top of the page); a bar on Home while it's above Home
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [security stance, stance, lock the house, lock up the house, locked up, lock down, lockdown, elevated, everyone away, we're leaving, leaving for the weekend, going on vacation, house set to, are you safe, check-in, i need help]
---

## What I can do

The house has four settings. **Home** is the everyday one. **Elevated** is for when you're away and others are home: I tell you about every unknown person or vehicle on camera, and when a camera, a thermostat or the camera connection goes offline. **Locked Up** is for when everyone is away: I tell you about every person, vehicle and motion, every thermostat change I see, and I record a short clip by myself of each unknown person. **LOCK DOWN** is for an emergency: the same, with a clip of each person, and everyone in the household is asked to tap I'm safe or I need help. Going up also checks the garage once.

Just ask: "lock the house up", "we're leaving until Sunday", "what's the house set to?" I show one approval listing what will change. If you give me a time you'll be back, I ask you then whether to lower it; it never lowers itself. If your calendar has a trip, I may ask whether everyone is out and offer a setting, in the app or in conversation. Say Not now and I don't bring it up again for that trip.

## Where to find it

Properties → Security. The current setting is at the top with **Change stance**. While the house is above Home, a bar on Home shows it and opens the same page. The adults authorized for household security can raise it or lower Elevated. Only the owner can lower Locked Up or LOCK DOWN, and leaving LOCK DOWN needs signing out and back in first, then lowering it on that page within 10 minutes.

During LOCK DOWN the check-in shows at the top of the app for everyone in the family, kids included. Adults see everyone's answer; a child sees only their own.

## When it doesn't work

If an approval says the stance changed since, someone else changed it first: look at the page and ask again. If alerts aren't reaching your phone, check that notifications are on in the ⋯ menu → Initiative. If the camera connection is down I say so, but I can't see anyone on camera until it's back.

## Limits

This does not disconnect the internet, and my alerts still depend on it. If the house loses its connection I can only say it went quiet. I don't lock doors, turn anything off, or call anyone: in danger, call 911. Phone alerts wait for your quiet hours to end in every setting, though the app shows them right away. The one exception is "I need help": it goes to the other adults' phones at once, day or night, if their notifications are on; a phone that is silenced may still not make a sound. I don't know who is home, so I ask. A camera counts as offline only after a day of silence, and I look for that about as often as my regular checks run. A clip starts some seconds after the camera notices someone, may miss them, and clips have not been tested on the real cameras yet.

## Under the hood

- Backend: `src/services/securityStance/index.js`, `src/services/securityStance/rules.js`, `src/services/securityStance/store.js`, `src/services/heldNudge.js`, `src/controllers/securityStance.js`
- Action: `set_security_stance` in `src/services/actions/securityActions.js` (owner-authorized 2026-12-26; never standing)
- Hooks: `src/controllers/eufyEvents.js` (alerts, clips), `src/controllers/nestWebhook.js`, `src/controllers/guardian.js` (dispatch reason `stance`), `src/jobs/incidents.js` (backstop)
- Frontend: `../../../companion/src/components/HouseWatch.tsx`, `../../../companion/src/api/houseWatch.ts`
- Migration: `db/migrations/0146_security_stance_and_heads_up.up.sql`
- Fresh sign-in: the `auth_at` claim set at Google sign-in by proxy_service's companionAuth route; a refresh carries it and never renews it. Without the proxy change deployed, LOCK DOWN can't be lowered.
- Quiet hours: `throughQuiet` in heldNudge, set only for "I need help" (owner, 2026-12-27)
- Tests: `src/services/securityStance/securityStance.test.js`, `src/services/actions/securityActions.test.js`
- Design: `docs/architecture/security-stances.md`
