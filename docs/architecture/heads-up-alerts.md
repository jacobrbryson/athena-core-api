# Heads-up alerts

**Status: built 2026-12-26 (`src/services/headsUp/`), migration 0146 and deploy
pending.** Supplies covers car gas only until the readiness board exists, and
the family rally step is left out until that is built. Written with the owner, who asked that turning it on never depend on finding a setting.

When separate warnings start adding up, Athena sends one message that connects
them, says why, and suggests what to do while there is still time.

> **Heads-up: a rough night may be coming.**
> **Why:** Ice storm warning from 9 PM. The county page says roads may close.
> The heater has one day of fuel.
> **Worth doing by 6 PM:** Get heater fuel, test the CO alarms.
> **Couldn't check:** Power company outage map.

## Turning it on

It starts off, because an adult chooses to be alerted. It must be easy to find
and quick to turn on. Three ways, all of which lead to the same one-tap
approval:

1. **Ask.** "Turn on heads-up alerts", "warn me when things start stacking up".
   Asking "are heads-up alerts on?" gets a straight answer with the card.
2. **Athena suggests it.** When it is off and the rules below would have sent a
   message, she offers it in the conversation or as a card on Home, with the
   reason: "The ice warning and the county closure would have been a heads-up.
   Want me to send these from now on?" **Turn on** and **Not now** are on the
   card. This is never a push, because the person hasn't opted in. After **Not
   now** she doesn't offer again for 30 days, but asking always works.
3. **See it.** Its on/off state and switch sit on the Readiness strip on Home
   (once built) and with the security stance on Property → Security. No
   settings page is the only way in.

"Turn off heads-up alerts" works the same way. Phone notifications must also be
on for the person; if they aren't, the same card says so and offers the fix.

## It adds to existing alerts and never replaces them

The owner removed interruption limits on 2026-09-19 so nothing would be missed.
Storm, 911, freeze, outage and camera alerts keep arriving exactly as they do
now. "Only when signals stack up" applies to this new message alone. It must
never hold back, merge or collapse another alert.

## What counts as a signal

| Group | Examples | Source | Exists today? |
|---|---|---|---|
| **Weather** | Ice storm, high wind, hard freeze | National Weather Service | Yes |
| **Home** | Suspected outage, heating not keeping up | Outage watch, Nest | Yes |
| **Nearby** | Serious 911 calls close by | PulsePoint on the phone | Yes |
| **Official notices** | Curfew, road or school closures | A county page added to News | Partly |
| **Supplies** | Low gas, heater fuel, medicine | [Readiness board](readiness-board.md), Smartcar | Gas only |
| **Security** | Unknown person or vehicle while the house is Locked Up | [Security stance](security-stances.md) and sightings | Sightings only |

## When it speaks

1. **At least two groups** are active for the same place and the same 48 hours.
2. **At least one is an outside event** (weather, nearby, official, an outage or
   security). Low supplies alone never trigger it.
3. **One cause counts once.** An ice warning and the person's own ice alert are
   both weather, so they don't stack.
4. **Old or failed readings don't count.** They are listed under "Couldn't
   check".

These rules live in code. A model may read a county notice or word the message;
it can't decide whether to send one.

| Level | When | What the person sees |
|---|---|---|
| **Yellow** | Two groups | A message and a banner on Home |
| **Orange** | Three groups, or two with a severe event already under way | The same, marked urgent |

## One situation, one thread

- It updates when a new group joins, the level rises or a deadline moves up, and
  says what changed.
- It closes with one all-clear that lists anything still open.
- **Got it**, **Not useful** and **Mute this one** are on every message. Muting
  covers that situation only. Feedback never silences a future one by itself.

## Suggested steps

Up to three, from a fixed list in code: check readiness, add to the grocery
list, start a [family rally](family-rally-plan.md), or raise the security
stance. A button only opens that screen or its approval card.

## Defaults

1. Off until an adult turns it on for themselves, by any of the ways above. Kids
   don't get it.
2. Pushes wait for quiet hours to end, even at orange. Existing urgent storm and
   911 alerts still come through at night.
3. Two groups are enough to send one.

## Known limits

- It is not an emergency service and can miss things. Official warnings and 911
  come first.
- It needs a connection, so its value is mostly before the storm.
- County pages vary. The message links the notice and says when it was posted.

## Before building

1. **Owner's explicit OK for the action layer.** Turning it on or off by chat is
   a new action in `src/services/actions/`, which is protected. It is never
   standing, following the pattern of `set_guardian_reports`.
2. **Keep it out of Initiative.** Deliver on the Guardian Engine's footing
   (`athena_nudge` + `push.deliverNudge`). `src/services/initiative/` needs no
   change.
3. **No new polling.** Evaluate when a source records something new, with the
   existing `athena-incidents` job as the backstop.
4. **Check which civil notices the weather service feed carries** (such as civil
   emergency messages) and whether `src/services/pulsepoint/nws.js` keeps them.
5. Ship with a capability file and a `LEDGER.md` line. The file is what lets
   Athena recognize a request to turn it on.
