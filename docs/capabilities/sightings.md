---
id: sightings
title: Camera sightings
summary: I log who and what the home cameras see — known people, pets and cars by name, strangers, and people I couldn't make out — and alert you when you ask.
where: the left menu → Property → Security → Sightings
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [last saw, last see, did you see, have you seen, was the dog out, dog out, dog escaped, got out, in the yard, at the door, stranger, who was, who came, sighting, sightings, seen on camera, back fence, red van, white suv]
---

## What I can do

When a household camera sees motion, a person or a doorbell press, the bridge
sends me one frame. I compare it with the gallery — the people, pets and
vehicles you've named, with up to three reference photos each — and log every
living thing and vehicle in it: who (by name when it clearly matches; for a
person nobody can name, "stranger" only when they're seen clearly, and "someone
I couldn't make out" when they're too far, facing away or half hidden, which is
often family; otherwise something like "deer" or "white pickup"), which
camera, where in the scene, which zone if you've named the camera's zones, and
how sure I was.

Ask "when did you last see Wynter?" and I'll answer from that log — for
example "3:32 pm today, by the back fence, on the Backyard camera" — and say
so when the camera wasn't sure.

You can set alerts like "tell me when Wynter is seen on the Backyard camera
outside the back fence" or "tell me when a stranger is at the Doorbell". I send
them to your phone like my other alerts: only if alerts are on for you, once
per occurrence (a dog seen three times in ten minutes is one alert), and held
until quiet hours end. Alerts for strangers and strange cars (any vehicle not in
the gallery) are different: every camera event is its own alert, so a busy
evening can mean a lot of pushes. A stranger alert also covers someone the camera
couldn't make out, and says so, so nobody unknown slips past it. Naming your own cars with **This is…** stops
them counting as strange. Each alert has an on/off switch: while it's off the
cameras still log everything, and nothing from that time is sent when you turn
it back on.

## Where to find it

The left menu → Property → Security → the Sightings card. **Log** shows ten
sightings per page, with older pages available, and shows each frame. Every unnamed row ("stranger", "unknown dog",
"white pickup") has a **This is…** button: correct its kind, pick someone from
the gallery, or add a new name (and an optional description). That frame is kept
as a starred image and becomes one of their reference photos — unless they
already have three, in which case the row still takes the name and I say the
photo wasn't added. Other unnamed sightings on the same camera around then are
listed to tick if they're the same one; nothing else is renamed. **Add another…**
records a second known person, pet, or vehicle in the same frame, so you can
mark both Dexter and Wynter. **Gallery**
adds names: give a name, kind and short description, then add reference photos
from kept images (take a fresh image while they're in view first, or use
**This is…** on a sighting). For a known person, you can explicitly link their
gallery entry to a person in your app profile; their profile picture then shows
beside their sightings when available. **Alerts & zones** sets alerts and names the areas
each camera sees. **Accuracy check** shows camera frames one at a time so you
can tick who was really in each one (gallery names, plus how many people weren't
in the gallery and how many nobody could make out); it then scores how often my
recognition got it right — household people named, wrong names, and "strangers"
who were really someone known. It's the yardstick for a planned rebuild of the
recognition. Frames you label are kept until you delete them there (one with
**Undo**, or all at once), and labelling changes no sighting or alert.

## When it doesn't work

- **Nothing in the log.** The bridge on the household computer has to be
  running and set to send events. Battery cameras may also be asleep; motion
  wakes them.
- **"Someone I couldn't make out" for someone you know.** That's the honest
  answer when they're far up the driveway or facing away; use **This is…** to
  name the row.
- **The wrong name, or "stranger" for someone you know.** Add clearer reference
  photos (face and full body, in daylight) and a description. Night and
  distance make names unreliable, so I fall back to a generic label.
- **An alert didn't arrive.** Alerts must be on in Initiative settings, and
  anything during quiet hours waits until they end.

## Limits

- **Packages are logged too, but never named.** A box or mailer left at the
  door is a "package"; the cameras can't learn one. See
  [packages.md](packages.md) for what happens next.

Only authorized adults in the household can see sightings or the gallery, and
only they can ask me about them. Sightings and their frames are kept 30 days,
then deleted. Removing someone from the gallery deletes all their sightings
and alerts. I never try to identify a stranger beyond calling them a stranger;
only you naming a sighting with **This is…** changes one, and naming one never
renames the others.

Recognition is the vision model's best judgement from one frame — reliable
for distinctive pets and vehicles in daylight, much less so for people at a
distance, from behind or at night, and the model may decline to name people
from faces at all. Each motion event takes one extra snapshot, which uses
camera battery. Events while the bridge or Athena is down are not logged
later. Motion frames are not kept unless something was seen in them.

## Under the hood

- Bridge: `../../../eufy-bridge/server.mjs` posts each event and one frame to `ATHENA_EVENTS_URL` with the bridge token.
- Ingress: proxy `POST /api/v1/webhooks/eufy` → core `POST /webhooks/eufy` (`src/controllers/eufyEvents.js`).
- Service: `src/services/sightings.js` — gallery, zones, identification (task `vision`), log, rules, 30-day prune (nightly `sightingsPrune`).
- Unsure (2026-12-06, `docs/architecture/sightings-v2.md` phase 0): an unnamed person is `unsure` when the model says so or its confidence is under 0.7. Stranger rules match `stranger` and `unsure` (`UNKNOWN_PEOPLE`); `activeAlerts` words an unsure row "someone the camera couldn't make out"; the morning report (`guardianEngine/store.js overnightStrangers`) counts them apart.
- Accuracy check: `src/services/sightingsEval.js`, routes `GET|POST|DELETE /projects/property/security/sightings/eval`, `GET …/eval/next`, `DELETE …/eval/:id`; audited `eufy_eval_label|remove|clear`. Migration `0135_sighting_eval`; frames copied to `gs://athena-security-media/sightings-eval/`. Removing a subject deletes labelled frames that mention them.
- This is…: `POST /projects/property/security/sightings/:id/teach` → `teachFromSighting` — copies the frame into `securityMedia.save` + `addPhoto` (stars it), renames that row and any `alsoIds` (refused if from the same frame); audited `eufy_teach_sighting`.
- Paging and multiple entities: `GET /projects/property/security/sightings?page=&filter=`; `POST /projects/property/security/sightings/:id/entities` creates another row for the same frame, audited `eufy_add_sighting_entity`.
- Person pictures: `PUT /projects/property/security/subjects/:id/person` links a gallery person to one of the caller's `user_memory` person/family UUIDs; `familyPeople.overview()` supplies their private portrait or linked contact photo. Migration `0086_sighting_person_link`.
- Alerts: initiative trigger `sighting_alert` (`src/services/initiative/triggers.js`).
- Chat: the `sightings` need (`src/services/needs.js`), adults in `EUFY_AUTHORIZED_PROFILE_IDS` only.
- Tables (migration 0083): `athena_sighting_subject`, `athena_sighting_subject_photo`, `athena_camera_zone`, `athena_sighting`, `athena_sighting_rule`. Frames in `gs://athena-security-media/sightings/`.
- Frontend: `../../../companion/src/components/SecuritySightings.tsx`.
