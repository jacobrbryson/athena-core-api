# Family rally plan

**Status: design only, approved by the owner 2026-12-26. Nothing here is built.**
Approving this design does not authorize the action-layer change it needs; see
[Before building](#before-building).

One adult sets a place and time, and everyone taps when they get there. Athena
nudges anyone who hasn't, then tells the adults who is still unaccounted for.
It is meant for ordinary days (a fair, a mall, a game) as much as emergencies.

**Out of scope for version 1:** any use of location, messages to outside
contacts, radios or walkie-talkies, offline maps.

## Setting it up

- **Start** from a **Rally** button on the Family page, or by asking: "meet at
  the north gate at 3:30".
- **Place:** a saved place, an address, or plain words such as "by the
  carousel". Many meeting spots have no address, so plain words must work.
- **Time:** one meeting time plus a grace period, 10 minutes by default.
- **People:** tick who is coming. Anyone without a device is assigned an adult
  who can check them in.
- **Backup spot:** optional, for when the first place is closed or unsafe.
- **Approval:** one card shows all of this. Nothing goes out until the adult
  approves it.

## Checking in

Everyone in the rally sees the same screen: place, countdown and each person's
status.

| Tap | What happens |
|---|---|
| **I'm here** | Marks the person arrived; their nudges stop |
| **Running late** | Pick 5, 15 or 30 minutes; their nudges move by that much |
| **I need help** | Alerts every adult in the rally at once, with a **Call 911** button they can press |

- An adult can check in someone else. The screen says who did it: "Skylar,
  checked in by Ross".
- With no signal, a tap is saved on the device with its real time and sent
  later. The person sees "Waiting to send", never a false "Sent".

## Nudges

Example for a 3:30 meeting with the default grace period:

| Time | Who hears | Message |
|---|---|---|
| 3:20 | Everyone not checked in | "Meet at the north gate in 10 minutes." |
| 3:30 | Everyone not checked in | "It's time. Tap when you're there." |
| 3:40 | That person and all adults in the rally | "No check-in from Thomas yet. His phone may be off or out of signal." |
| 3:50 | Adults only | Same status, with buttons to extend, check him in or end the rally |

After 3:50 the nudges stop, but the person stays at the top of the screen until
an adult resolves it. Athena never says someone is missing or in danger, only
that there is no check-in. Real wording must use the person's name or their
stated pronouns, never pronouns guessed from a name.

## Changing and ending

- Changing the place or time alerts everyone and asks them to tap **Got it**.
- The rally closes when everyone is in, or when an adult ends it.

## Privacy

- No location is read, not even at check-in. A tap means "I say I'm here", not
  proof.
- Only people in the rally and the family's adults can see it.
- Check-ins are deleted after 7 days and never go into Athena's memories.

## Defaults

1. Only adults can start, change or end a rally. Kids can check in and ask for
   help.
2. Rally alerts come through quiet hours, as reminders a person sets do now.
3. "I need help" goes to the rally's adults only, never to outside contacts.

## What it can build on

- **Timing:** one-time wakeups, the pattern in `src/services/reminderWakeups.js`
  (one Cloud Task per due time, hourly backstop). No polling scheduler.
- **Alerts:** the person-requested reminder path (`src/services/timeReminders.js`),
  not Initiative. `src/services/initiative/` needs no change.
- **Offline taps:** the queue used by the door-to-door street check
  (`companion/src/components/doorMarks.ts`).
- **People:** family members and child profiles (`src/services/family.js`).
- **Later:** the same check-in could serve the LOCK DOWN "I'm safe / I need
  help" prompt in [security-stances.md](security-stances.md).

## Known limits

- Nudges can't reach a phone that is offline. The place and time stay visible
  only if the plan loaded beforehand.
- The kid Base screen refreshes every 30 seconds while open. Whether kids'
  devices get notifications when it is closed is unconfirmed.

## Before building

1. **Owner's explicit OK for the action layer.** Starting a rally by chat adds a
   new action to `src/services/actions/`, which is protected.
2. **Test notifications on a kid's device** with the app closed. If they don't
   arrive, decide how kids get nudged.
3. **Test a wakeup's delay end to end.** Rally nudges are minutes apart, so a
   late job matters more than it does for an ordinary reminder.
4. Ship with a capability file and a `LEDGER.md` line in `docs/capabilities/`.
