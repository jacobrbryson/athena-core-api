---
id: birthdays
title: Birthdays
summary: Ask when someone's birthday is — yours, the kids', or anyone in your Google Contacts — and how old they'll be.
where: Ask in chat or a live conversation
status: live
surfaces: [companion]
audiences: [adult]
triggers: [birthday, birthdays, when was born, how old, turning, whose birthday, upcoming birthdays]
---

## What I can do

Ask me when someone's birthday is, whose is coming up, or how old someone will
be. I know yours and the children's from the family profiles, and other
people's from your Google Contacts, if you've linked them.

## Where to find it

Just ask, in chat or out loud: "When's Thomas's birthday?" "Whose birthday is
next?"

## When it doesn't work

- **I say there's none saved:** that person has no birthday on the family's
  profiles or in Google Contacts. Adding it to their contact is enough.
- **I only know the family's:** Google Contacts isn't linked, or I couldn't
  read it just then.

## Limits

- I read birthdays; I don't change them.
- Without a year saved I know the day but not the age.
- With no name asked, contacts are listed only for the next 60 days.

## Under the hood

**Never sent to a model.**

- Backend: `src/services/birthdays.js`, a `needs` source (`birthdays`, optional
  `query`) used by chat and by live conversation's `look_up`
  (`src/services/needs.js`, `src/services/needsSchema.js`).
- Reads: `profile.birthday`, `src/services/familyPeople.js` overview,
  `src/services/community.js` `contactsFor` (cached briefly).
- Tests: `src/services/birthdays.test.js`.
