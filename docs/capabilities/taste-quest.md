---
id: taste-quest
title: The Great Taste Quest (kids rate 100 foods)
summary: Kids rate 100 pictured foods 1-5 or "want to try" in a Guardians mission; answers feed dislikes, meal ideas and a try list parents see.
where: Kids — Base → Your move → "Play the Taste Quest", or the Food tab; grown-ups — Health → Nutrition → Manage → Favorites (play your own, or see a child's)
status: partial
surfaces: [companion]
audiences: [adult, child]
triggers: [taste quest, great taste quest, taste tester, rate foods, rating foods, 100 foods, hundred foods, want to try, try list, what foods does thomas like, what foods does skylar like, foods they want to try, food ratings, how many foods, taste test]
---

## What I can do

The Great Taste Quest is a Guardians mission for the kids. Each kid goes
through 100 foods on their own tablet, one at a time, each with a picture I
painted. For each one they tap 1 to 5 stars, "I want to try it!", or "Never
had it". I say something now and then as they go: when they love something,
when they really don't, when they want to try one, at milestones (10, 25,
halfway, 75, 90, 99) and every few foods in between, sometimes with a fun fact
about the food. They can see and change any answer.

What their answers do:

- **1 star** puts the food on that kid's disliked foods, so meal ideas steer
  around it. Changing it to anything else takes it back off.
- **4 or 5 stars** count as loves when I suggest meals on the Provisions page.
- **"I want to try it!"** goes on their try list, which their parent sees.

When a kid finishes all 100, their part of the mission is done. When both
have, the mission finishes and each earns the **Taste Tester** badge.

Grown-ups can play it too, for themselves, from their own Nutrition page: the
same 100 foods and pictures, open any time, and their answers work the same
way on their own dislikes and meal ideas. There's no mission and no badge for
a grown-up.

For a parent: a child's Nutrition page has a **Taste Quest** panel with how far
they've got, their try list first, then their foods by stars and the ones
they've never had. You can ask me about it too ("what does Skylar want to
try?"). A parent can't answer for a child; each kid plays their own.

## Where to find it

- **A kid:** once a grown-up has pressed Go, the quest is in **Your move** on
  Base: tap "I'm on it!", then **Play the Taste Quest**. It's also on the
  **Food** tab, which is all about the quest: how far they've got, a button in,
  and their five-star foods and try list. It stays after they've finished, so
  they can go back and change answers.
- **A grown-up, for themselves:** Health → Nutrition → **Manage**, the
  **Favorites** tab: **The Great Taste Quest** panel above Disliked foods has
  **Play the Taste Quest** (then **Keep going** or **Change my answers**).
- **A parent, for a child:** the same page with the child's button picked at
  the top: the child's **Taste Quest** panel, read-only.
- **Approving and starting it:** like every Guardians mission, on the Guardians
  page, where it waits as a draft for an adult to approve and press Go.

## When it doesn't work

- **The kid sees a countdown:** the quest opens at its start time (Friday
  12-18 at 9:00 AM for the first one), even if Go was pressed earlier.
- **"There's no Taste Quest going right now":** it hasn't been approved and
  started yet, or it finished more than 30 days ago.
- **A picture shows an emoji instead:** the painting failed or is still
  loading. The food can still be rated.
- **No Taste Quest panel on a child's page:** they haven't answered any foods
  yet, or the server is missing migration 0140.

## Limits

- The list is the same 100 foods for every kid, chosen ahead of time. I don't
  change it or add foods during the quest.
- My lines in the game are written ahead of time and picked by code. I don't
  make them up as I go.
- Ratings are what a kid told me, not a diet plan. A 1 is a dislike, not an
  allergy.
- The try list is only a list. I don't buy or cook anything from it unless a
  grown-up asks.

## Under the hood

- Food list: `src/config/tasteFoods.js` (100 keys; a key must never change once
  answered). Pictures: `provisions.dishImage`, painted once and shared with
  meal ideas by name; `scripts/paintTasteFoods.js` paints them ahead.
- Answers: `athena_food_rating` on the kid's own `profile_id` (migration
  `db/migrations/0140_taste_test.up.sql`).
- Game: `src/services/guardianMissions/taste.js` (`state`, `rate`, `adultState`, `adultRate`, `summary`,
  Athena's authored `LINES` and `FACTS`); routes `/api/v1/guardian-missions/kid/taste*`
  in `src/routes/guardianMissions.js`, kid-only through `asKid`; a grown-up's own
  at `/api/v1/dashboard/health/taste*` (`src/controllers/healthPlan.js`, own profile
  only, never `?for=`). A grown-up's finish lines (`LINES.finishAdult`) carry no hint. The 100th
  answer completes the kid's `game` step; the badge comes from the debrief
  (`src/config/badges.js`, key `taste-tester`).
- Plan: `scripts/draftTasteTest.js` saves the draft and its start time;
  `planning.normalizeGame` accepts `kind: "taste"`.
- Meal ideas: `provisions.withLogged` adds 4-5 star foods as loves. Parent view:
  `healthPlan.nutrition` returns `tasteTest` (never to a kid, `familyFood.kidView`).
- Companion: `../../../companion/src/components/TasteQuest.tsx`, opened from
  `../../../companion/src/components/KidHome.tsx` and `../../../companion/src/components/KidFood.tsx`;
  parent panel in `../../../companion/src/components/NutritionPage.tsx`.
