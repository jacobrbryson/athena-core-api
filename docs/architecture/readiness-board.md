# Readiness board

**Status: built 2026-12-27 (migration 0148).** Design approved
by the owner 2026-12-26. On 2026-12-27 the owner authorized one chat action,
`update_readiness`, which always asks and can never stand, and added supplies
the kids can count: drinking water (goal 12 gallons), flashlights (4 that work),
first aid kits (1), shelf food (24) and warm blankets (4). Goals are per family.
Counted items are green at the goal, yellow below it, orange at none. The kids'
counts update the board right away (owner's choice); they never see cash,
medicine, gas, heat or alarms.

A small board on Home that answers one question: if the power went out tonight,
what would we be short of?

**Out of scope for version 1:** alerts of any kind, sensors, and guessing stock
from purchase history.

## On Home

A slim strip sits below the current metric tiles. The tiles and their order do
not change.

> **Readiness: 2 need attention** · CO alarms not tested in 5 weeks ·
> Children's medicine expires Jan 9

- The strip takes the color of its **worst** item, never an average. Worst to
  best: orange, yellow, gray, green.
- Tapping it opens the full board, worst items first.
- Only when every shown item is green does it shrink to "Ready · all 6 checked"
  (the count is the number of items shown).

## The six items

| Item | Green | Yellow | Orange | Source |
|---|---|---|---|---|
| **Gas** (lowest car) | Half tank or more | A quarter to half | Under a quarter | Smartcar, or a tap |
| **Cash at home** | Enough | Some | None | Tap |
| **Medicine** (worst entry) | Over 14 days left, in date | 7–14 days left, or expires within 30 days | Under 7 days left, out or expired | Refill or expiry date entered by hand |
| **Batteries and lights** | Stocked | Low | Out | Tap |
| **Backup heat** | Works, fuel for 3 days or more | Fuel for 1–2 days | None, or doesn't work | Tap |
| **Carbon monoxide alarms** | All tested in the last month | Test overdue | One failed, missing or past its replace-by date | Tap after testing |

An item that doesn't apply can be hidden. A family can add its own, such as
water.

## Rules that keep it honest

1. **Old answers fade to gray "Check again"; they never stay green.** Gas fades
   after 3 days, backup heat after 60, cash and batteries after 90. Medicine
   follows its dates. An overdue alarm test turns yellow, not gray.
2. **Backup heat can't be green unless the carbon monoxide alarms are.** It is
   held at yellow and says why: "Heater ready, but test the alarms first."

Each item shows its reason and age, such as "Tested Dec 3 by Ross". An item
never answered is gray, "Not checked".

## Updating it

- **One tap per item:** "Still good", "Low" or "Out", with an optional note.
- **Check everything:** walks through every item in one pass, for the day before
  a storm.
- **By chat:** "I tested the CO alarms" shows an approval card, then updates the
  board.
- **Restocking:** **Add to grocery list** uses the existing Keep list.

## Privacy

- Cash is only "enough, some or none". Never store an amount or where it is
  kept, including in notes Athena writes.
- Medicine uses whatever label the person types. Doses are not asked for.
- Only the family's adults see the board.

## Defaults

1. The board sends no alerts, even for an overdue alarm test. It only changes
   color. The later heads-up alerts feature may read it.
2. The color limits are the ones in the table above.
3. Any adult in the family can update any item.

## What it can build on

- **Gas:** `src/services/connectors/smartcar.js` already reads fuel percent.
- **Home styles:** the tones used by `HomeStat` in
  `companion/src/components/DashboardHome.tsx`.
- **Restocking:** the existing add-to-grocery-list action.
- **Not a source:** `src/services/provisions/` sorts batteries and medicine into
  "household" and leaves them out. Having bought something once doesn't mean it
  is in the house now, so purchase history must not set a color.

## Known limits

- Apart from gas, the board knows only what someone tells it. It can't sense an
  alarm or count batteries.
- Gas depends on the car reporting fuel through Smartcar. Otherwise it is a tap.

## Before building

1. **Owner's explicit OK for the action layer.** Updating an item by chat adds a
   new action to `src/services/actions/`, which is protected.
2. **Confirm a separate orange.** Home's tiles use good and warning tones today;
   check whether a distinct orange exists or needs adding.
3. **Pair every color with words or an icon,** so the board doesn't depend on
   telling yellow from orange.
4. Ship with a capability file and a `LEDGER.md` line in `docs/capabilities/`.
