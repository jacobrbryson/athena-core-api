---
id: kids-food-log
title: Kids' food logs and disliked foods
summary: Parents keep each child's food log, targets, favorites and dislikes; kids log their own food and water from the Food tab of their Base, with no numbers.
where: Parents — Health → Nutrition → Manage, then the Me / child buttons at the top (or a child's page under Family → "food log"); kids — the Food tab on their Base
status: partial
surfaces: [companion]
audiences: [adult, child]
triggers: [kid's food, kids food, child's food, thomas ate, skylar ate, log for thomas, log for skylar, what did thomas eat, what did skylar eat, my kids eat, food tab, my food, i ate, i had, water cups, disliked foods, dislike, don't like, doesn't like, hates, picky, won't eat, favorite foods, food log]
---

## What I can do

A child in the family has their own food log, kept on their own profile and
separate from their parent's. It works the same way an adult's does.

For a parent: you can open any of your children's logs and do everything you
do with your own. Log food by telling me, by a photo, by a barcode, by
searching or by typing it in; set servings; star favorites; fix or remove
what's logged; set their daily targets; and see their trends and reports. You
can also ask me in chat, "Thomas had a PB&J for lunch", and I'll put it on a
card for you to approve before I log it to his food log. I only ever log to
your own children's logs.

For a kid: you have a Food tab on your Base. Tell me what you ate, or take a
picture, and I'll write it down. Tap one of your favorites or something you
had before to log it again. Tap + 1 cup for each cup of water. Tap the star to
make a food a favorite, and add the foods you don't like. Your grown-up can see
your food log too.

Anyone, adult or kid, can keep a list of disliked foods. Meal ideas on the
Provisions page steer around everyone's dislikes and lean toward their
favorites, and food search marks a food whose name has a disliked one in it.

## Where to find it

- **A parent, for a child:** Health → the Nutrition card's **Manage** opens
  the Nutrition page. If you have children, buttons at the top read **Me**,
  then each child's first name. Pick a child and the whole page is theirs:
  Overview, Log Food, Favorites (with **Disliked foods** under it), Meals,
  Targets and Reports. A child's own page under Family → People also has a
  "*Name*'s food log" button.
- **A kid:** the **Food** button 🍎 on the left of your Base. **Today** and
  **Yesterday** switch the day.
- **Disliked foods:** the Favorites tab of the Nutrition page (yours or a
  child's), or **I don't like** on a kid's Food tab.

## When it doesn't work

- **No child buttons on the Nutrition page:** only someone with a parent role
  in a family with child profiles sees them. A child who isn't on the family's
  profiles has no log to open.
- **"Disliked foods aren't set up on this server yet":** the server is missing
  its database update (migration 0139). Favorites and logging still work.
- **A photo or "Tell Athena" fails:** the same as for an adult's log. Try again
  closer, or type it in a few words.

## Limits

- A kid's own Food tab never shows calories, macros, nutrients or targets.
  Those are on the parent's view only. That was the family's choice, so I don't
  read a child their numbers either.
- A kid can't type in numbers, edit a logged food's numbers, or change
  targets. They can remove a food and log it again.
- In chat I log food for a child only when a parent asks, always with an
  approve card, never by a standing approval. I can't fix or remove a child's
  logged food by talking; that's done on the page.
- Dislikes are names only. They are not allergies, and I don't treat them as
  safety rules.
- Meal ideas use the dislikes of the person asking and their own children,
  not another household's.

## Under the hood

- Storage: a child's log is the ordinary `nutrition_entry`, `nutrition_favorite`
  and `nutrition_target` rows on the child's own `profile_id`. Dislikes:
  `nutrition_dislike` (migration `db/migrations/0139_nutrition_dislike.up.sql`).
- Who may reach what: `src/services/familyFood.js`. `kidFor`/`kidsOf` scope a
  parent to the children of the family where they hold an owner, parent or
  guardian role (`family.getFamilyForProfile`). `kidView` strips every number
  but water from what a child is sent.
- Routes: every food route in `src/routes/companion.js` takes `?for=<child
  uuid>`. `src/controllers/healthPlan.js` `whose()` resolves own / parent /
  kid; handlers marked `kid` are the only ones a child may call. New routes:
  `POST /dashboard/health/nutrition/:uuid/repeat`, `POST|DELETE
  /dashboard/health/dislikes`, `GET /dashboard/health/kids`.
- Service: `src/services/healthPlan.js` `repeatEntry`, `starEntry`, `dislikes`,
  `saveDislike`, `removeDislike`, `isDisliked`. Search marks dislikes in
  `src/services/foodSearch.js`; meal ideas merge them in
  `src/services/provisions/index.js` `withLogged`.
- Chat: action `log_kid_food` in `src/services/actions/healthActions.js` (the
  owner's explicit OK 2026-12-17, parents only, never standing) →
  `src/services/foodLog.js` `resolveKid` / `logKid`, which checks the child
  again when it runs.
- Companion: `../../../companion/src/components/NutritionPage.tsx` (Me / child switch,
  `?kid=`, Disliked foods panel), `../../../companion/src/api/healthPlan.ts`
  (`healthPlanApiFor`, `HealthPlanApiContext`), `../../../companion/src/components/KidFood.tsx`
  (kid Food tab, `/food`), `../../../companion/src/components/KidHome.tsx`.
- Tests: `src/services/familyFood.test.js`, `src/controllers/healthPlan.test.js`,
  `src/services/foodLog.test.js` (log_kid_food), `src/services/healthPlan.test.js`
  (dislikes, repeat).
