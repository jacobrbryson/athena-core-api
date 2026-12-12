# Camera sightings v2: local recognition

**Status (2026-12-06):** the owner approved option B and phase 0 ("Approve,
start phase 0"). Phase 0 is live since 2026-12-06 (core_api 3b20b51,
companion a63ab7f): the `unsure` label, the Accuracy check (migration
`0135_sighting_eval`, applied), and the baseline scorer
(`src/services/sightingsEval.js`). Phases 1–4 are not built. Decisions 1, 2
and 6 in section 7 are made; 3, 4, 5 and 7 are still open.
Decisions that need the owner are marked **DECIDE** and collected at the end.

The owner, 2026-12-06: sightings "often labels me stranger" because the frame
doesn't show him well, and the feature "is in need of a dire overhaul". He
likes the idea and wants a complete rebuild. He asked whether Athena could use
her own neural network for the image work. **Accuracy matters much more than speed.**

## 1. What is happening today (measured)

Source: read-only SELECTs on `athena_sighting*` and `llm_call_log`, the
BigQuery billing export, and a random sample of 40 "stranger" frames pulled
from `gs://athena-security-media/sightings/` and looked at one by one. The
window is 2026-11-06 to 2026-12-06, which is all the data there is, because
rows are kept for 30 days.

### How it works now

The bridge posts **one** fresh snapshot per motion, person or doorbell event.
`identify()` sends that frame to `gemini-3.5-flash-lite` together with **every**
gallery reference photo: 9 subjects and 25 photos, so about 26 full-size images
per call. The model returns names. Any person it does not name becomes
`"stranger"` in code (`cleanSubjects`), whatever the model actually meant.

### The numbers

| | Count (30 days) |
|---|---|
| Vision calls | 2,477 (about 83/day; 203 on 12-06) |
| Frames kept (something seen) | 1,895 |
| Person rows named | 1,126 |
| Person rows labeled **"stranger"** | **1,173** (51% of all person rows) |
| "Stranger" rows within 3 min of a *named* person on the same camera | **852 of 1,174 (73%)** |
| Night person rows (after 5 pm or before 7 am ET) | 77 of 2,299 (3%) |

**Confidence is not informative.** Named rows are always 0.8–0.95. "Stranger"
rows bunch at 0.5 (594 of 1,173), which is the model saying "I don't know".
Code turns that into "stranger".

**Per camera:** the Driveway camera produces 969 of the 1,173 "stranger" rows.
It is mounted high under the eave and looks down a long driveway, so most
people are seen from above, at a distance, or from behind.

### The 40-frame sample, by eye

Random sample of frames with at least one "stranger" row (seed fixed, so it
can be repeated):

| What the "stranger" actually was | Frames |
|---|---|
| Very likely a household member: kids playing, someone doing yard work, a teen with the leaf blower, the same person who is named in the next frame | **27** (68%) |
| Real non-household people: Spectrum technician, a worker at the door, an evening visitor | 7 (18%) |
| Mixed: a family gathering on 12-06 where guests (correctly unknown) and household kids (wrongly unknown) are both in the frame | 5 (12%) |
| Nobody visible at all (a dark backyard frame) | 1 (2%) |

Why the household frames failed:

| Condition | Frames (of 27) |
|---|---|
| Far away: the person is a small figure up the driveway or across the yard | 9 |
| Facing away, or seen from directly above | 9 |
| Mid-distance and roughly facing the camera, but still not named | 6 |
| Night (IR, black and white) | 2 |
| Partly hidden (inside the garage door) | 1 |

**Measured on the same 40 frames.** A local person detector (YOLO11m, CPU)
found 66 people. The face detector (OpenCV YuNet, run on each person crop,
upscaled) then checked each one for a face:

| | People (of 66) |
|---|---|
| Any face detectable | 16 (24%) |
| Face ≥ 30 px | 8 (12%) |
| Face ≥ 40 px (a usable size for face recognition) | **3 (5%)** |
| Person height: median / 25th pct / 75th pct | 212 / 132 / 288 px |
| Person shorter than 150 px | 20 (30%) |

The detector found nobody in 3 frames. One is the dark frame where Gemini
reported a person who isn't there; the other two are a small figure on the
deck and someone half inside the garage.

### What this means

1. **Darkness is not the main problem; geometry is.** Most frames are in
   daylight. The cameras look down from high up, so a face is usually tiny,
   foreshortened, or not in view at all. Only 1 person in 20 shows a face big
   enough for face recognition. Any approach that depends on seeing a face
   will fail most of the time. That includes today's approach and a face-only
   local pipeline (ArcFace alone would fix almost nothing). The whole body,
   at a median of 212 px tall, *is* big enough for body re-identification.
2. **The evidence that would fix most errors is already nearby, unused.**
   73% of "strangers" appear within three minutes of a named person on the
   same camera. Usually that is the same person in the same clothes, seen
   better a moment earlier or later. Today each frame is judged alone.
3. **"Stranger" is doing two jobs.** It means both "I could see them, and
   they are not anyone I know" and "I couldn't tell". Only the first is a
   stranger.
4. **Recurring people are never noticed.** The same unnamed teen with a leaf
   blower appears again and again across weeks. Either that is a household
   member missing from the gallery, or the gallery's photos don't cover them.
   Nothing today says "this unnamed person has been here 40 times; who is it?".
   The same is true of a white SUV logged 148 times as "white SUV".
5. **Three reference photos is a hard ceiling.** The gallery cannot learn more
   than three views of anyone. Every photo also makes every call larger.

### What it costs

From the billing export, 2026-11-06 to 12-06: "gemini 3.5 flash lite image"
input was **$17.96** (59.9M tokens, about 24k image tokens per call), plus
about $3 of text. So sightings cost about **$21 a month at last month's
rate**. That is linear in motion events *and* in gallery size, so it was about
$50/month on 12-06's rate (203 calls). Every reference photo added makes every
future call about 1k tokens larger. Separately from cost, all 25 reference
photos, including the children's, go to Google on every motion event.

## 2. Options considered

| | A. Keep Gemini, fix around it | B. Local pipeline on BT-ONE (recommended) | C. Local pipeline + Gemini as second opinion |
|---|---|---|---|
| What | Multi-frame input, an "unsure" label, larger gallery, and only send likely matches | Detector → tracker → face + body + pet/vehicle embeddings → open-set matching against a gallery that learns | B, plus Gemini looks at "unsure" tracks |
| Accuracy ceiling | Low. The model has no memory of today's clothes, can't use 200 views of a person, and its confidence is uncalibrated | High. Gallery grows with every correction; same-day clothing memory; thresholds tuned on household data | Same as B; Gemini rarely beats a well-fed embedding match on views B can't resolve |
| Cost | Grows with events and gallery: $20–50+/month | ≈ $0 API; GPU time on a PC that is already on | B plus a few dollars |
| Privacy | Gallery and children's photos sent to Google on every event | Faces and embeddings never leave the house | Unsure frames go to Google |
| Works in LOCK DOWN (security-stances.md) | No | Yes | Partly |
| Failure domain | Cloud + bridge | Same as today's bridge: BT-ONE already has to be up for any sightings | Both |

**Recommendation: B.** Gemini leaves identity work entirely, and stays only for
what a local detector can't name well: packages, and an optional one-frame
description of an unknown vehicle or animal, with no gallery photos attached.

Why B beats C: an "unsure" verdict from B means the evidence isn't in the
pixels (a 40-pixel figure facing away). A bigger model doesn't recover that.
More frames, the same-day clothing memory, and the owner's corrections do. C
would add cost and send exactly the hardest, most private frames to the cloud
for little gain. It can be added later if the shadow numbers say otherwise.

## 3. Recommended architecture

```
Eufy camera ─event─▶ bridge (BT-ONE) ──burst of frames──▶ sightings-engine (BT-ONE, GPU)
                                                         │ detect → track → embed → match
                                                         ▼
                              tracks: label, verdict, scores, best crop, frame
                                                         │  (bridge token, as today)
                                                         ▼
                          core_api /webhooks/eufy → athena_sighting rows → rules → initiative
```

### 3.1 Capture: several frames per event, not one

The bridge takes a short burst while the camera is awake: a 4–6 s clip through
the existing `camera().record()` for `person` events, then up to 8 frames
sampled from it. For `motion` events it takes 3 fresh snapshots a few seconds
apart. More frames give more chances at a face, the person turning, or walking
closer. Battery cost on the battery cameras is the open question, so it is
measured per camera in phase 2, and it is configurable per camera.
**DECIDE:** clip vs. snapshot burst per camera.

### 3.2 The engine (new container on BT-ONE)

A Python service beside the bridge in `eufy-bridge/compose.yaml`. It is
non-root and read-only like the others, uses the RTX 4060 (8 GB; about 1.5 GB
needed, so it coexists with Ollama), and falls back to CPU if the GPU is busy.
Only the bridge can reach it, with no published port.

1. **Detect** people, dogs, cats, other animals and vehicles in every frame.
   Use an Apache-licensed detector (RT-DETR/D-FINE class) to avoid
   Ultralytics' AGPL.
2. **Track** across the burst (ByteTrack). One person walking through the
   clip is **one track**, so it gets one verdict built from all its frames,
   not one guess per frame.
3. **Embed** each track:
   - **Body re-ID** (the main signal): an OSNet/CLIP-ReID-class embedding of
     the whole person. This works from behind, from above and at a distance,
     which is where today's failures are.
   - **Face** (a strong bonus when present): detection plus an ArcFace-family
     embedding, whenever a face of at least ~40 px shows in any frame of the
     track. In a single frame that is about 5% of people. A multi-frame burst
     raises it, mostly at the Doorbell and near the garage. A face match is
     what anchors "today's look" (3.3).
   - **Pets and vehicles**: a general image embedding (DINOv2-class) of the crop.
     Wynter and Dexter are visually distinct, so this is an easy match.
   - **Quality** per crop: size, blur, brightness, face visible yes/no.
4. **Match** (open set) against the gallery: nearest neighbours per subject,
   each signal scored against its own threshold, fused per track.

### 3.3 Three kinds of memory

- **Long-term gallery.** Many embeddings per subject (up to ~200, pruned to
  keep variety), not 3 photos. It grows from the owner's corrections and from
  enrolment walks.
- **Today's look.** When a track is named with high confidence (by face, or
  by a strong body match), its body embedding goes into a **same-day** gallery
  that expires at local midnight. Later the same day, the far or from-behind
  view of the same person in the same clothes matches it. This one mechanism
  targets the 73% of "strangers" seen near a named person.
- **Recurring unknowns.** Unnamed tracks with good quality are clustered. When
  a cluster passes N sightings over M days, the Security tab shows it:
  "Someone I don't know has been here 23 times since Nov 20. Who is it?" Only
  the owner naming it enrols it. Nothing is enrolled by itself. This is a card
  on the Security tab, **not a push**.

### 3.4 Verdicts: "unsure" becomes a real answer

| Verdict | Meaning | Shown as |
|---|---|---|
| **named** | Matched a subject above that signal's threshold, with a margin over the next best | "Ross Bryson" |
| **likely** | Best match is clear but under the named threshold (e.g. body only, far away) | "Probably Ross" |
| **unsure** | Not enough evidence either way: too small, facing away, dark | "Someone (couldn't tell)" |
| **stranger** | Good quality (face visible, or a large clear body) and clearly unlike everyone in the gallery *and* today's looks | "Stranger" |

The log, chat ("when did you last see…") and the rules all see the verdict.
`likely` counts as a sighting of that person in chat, marked as not certain.

**Alerts. DECIDE.** The stranger and strange-car rules exist but are off
today. In v2, a "stranger" rule would fire on `stranger` verdicts. The open
question is `unsure`. Excluding it removes the false alarms about the family,
but a real stranger seen badly would then stay quiet. AGENTS.md forbids
dropping a true observation to save interruptions, so the default proposed
here is: **the stranger rule also fires on `unsure`**, worded differently
("someone I couldn't make out on the Driveway"), and the owner may switch that
off per rule. Every verdict is always logged; nothing is discarded. No rule or
initiative is enabled by this work. Rules stay as the owner has set them.

### 3.5 The feedback loop

- **This is…** on any row (including `unsure`, `likely` and `stranger`)
  enrols that track's best crops into the subject's gallery: face and body.
  There is no 3-photo ceiling, and nothing else is relabelled.
- **Not X** on a named row records a negative pair, so that view stops matching X.
- **Enrolment walk.** "Teach the cameras: walk past the Driveway camera now."
  The bridge records a clip, the engine pulls the household member's track,
  and the owner confirms the name. That is dozens of views in 30 seconds,
  including from behind and from above.
- Thresholds are recalibrated from accumulated corrections, in code, bounded,
  never by a model.

### 3.6 Gemini's remaining role

- **Packages:** keep the existing package logic (packageWatch), but send only
  the single frame, with no gallery, and only when the local detector sees no
  person in the porch/driveway zone *or* a box-like object. About 1.5k tokens
  per call, and well under $1/month.
- **Descriptions:** "white pickup", "deer". The same single-frame call is used
  for an unmatched vehicle or animal. A local alternative, `qwen2.5vl:7b`, is
  already on BT-ONE and can do this offline. **DECIDE:** Gemini or local.

### 3.7 Where data lives (privacy)

- **Embeddings (biometric templates) stay on BT-ONE**, in the engine's
  encrypted volume. core_api never holds a face template. Names, subjects,
  rules and rows stay in MySQL as today.
- Enrolment from Companion (This is…, Not X, enrolment walk) goes core_api →
  bridge (the same tailnet path and bearer token as `/snapshot` and `/clip`) →
  engine.
- Removing a subject deletes its embeddings on BT-ONE as well as its rows.
  The 30-day retention of rows and frames is unchanged; the same-day gallery
  expires nightly; long-term embeddings live until the subject is removed or
  the owner clears them.
- Children: the gallery already holds the children's photos (flagged when the
  feature shipped). v2 adds face/body templates for them, kept only on the
  household PC. **Decided 2026-12-07:** face and body templates for the
  children are fine (the owner: "children footage is fine on my property").
  They stay on BT-ONE like everyone else's.

## 4. Expected accuracy, and how it will be proven

Nothing here is promised until it is measured on this household's frames.

**Phase 0 builds the yardstick.** It freezes a labelled evaluation set of about
300 person tracks and 100 animal/vehicle crops from the current 30 days,
labelled by the owner in a quick labelling view (about 20 minutes). Both
systems are scored on the same set:

| Metric | Today (to be measured exactly) | v2 target |
|---|---|---|
| Household member labeled "stranger" | ~68% of "stranger" rows in the sample | **< 3%** (they become named, likely or unsure) |
| Wrong name (named as the wrong person) | Unknown; confidence can't show it | **< 1%** |
| Household member named or "likely" | ~50% of person rows | **> 85%** daylight, Driveway included |
| Real outsider called a known name | Unknown | **< 0.5%**; this is the safety number |

Why the targets are plausible: same-day clothing memory plus whole-body re-ID
is the standard answer for overhead, distant, from-behind views, and the
household is small (5 people, 2 dogs, 2 vans), which makes open-set matching
much easier than in benchmark settings. Why they might not be met: kids in
similar clothes, the first appearance of the day (no "today's look" yet), and
IR night frames. Those cases should come out as `unsure`, not as a wrong name,
and the safety metric is tuned first.

**Shadow before cutover.** The engine runs beside Gemini for at least a week.
Its verdicts are written to a shadow table and compared nightly. Cutover
happens only when it beats today on every metric above.

## 5. Cost comparison

| | API cost / month | Other |
|---|---|---|
| Today (Gemini + full gallery per frame) | ~$21 at last month's rate, ~$50 at 12-06's; grows with every photo added | none |
| v2 (local identity, Gemini only for packages/descriptions) | **< $1** | GPU time on BT-ONE (already always on): a few seconds per event, cents of electricity |
| v2 with the local VL model for descriptions too | **$0** | same |

## 6. Phased plan

Each phase ends with something the owner can look at. Nothing in phases 0–1
changes what the household sees.

| Phase | What | Changes for the household | Needs |
|---|---|---|---|
| **0. Yardstick + quick fix** (built) | Labelling view + frozen eval set; score today's Gemini. Quick fix: new rows get "unsure" when the model says it can't tell or is under 0.7 sure (744 of the existing 1,173 "stranger" rows were under 0.7; they keep their label unless the owner OKs a backfill). Stranger rules and the morning report still cover unsure. Labelling is frame-level (who was there, plus counts), since today's rows have no boxes; rows the owner already corrected with This is… look like model answers in the baseline | Fewer false "stranger" labels right away | Owner OK to keep the eval set's frames past 30 days; ~20 min of labelling |
| **1. Engine in shadow** | sightings-engine container: detect, track, face, body, pet/vehicle embeddings; gallery seeded from the 25 reference photos and named rows; shadow table, nightly comparison | None | Docker GPU on BT-ONE; owner OK for the new container and the model licences |
| **2. Multi-frame capture** | Bridge burst/clip per event; battery measured per camera | None (still shadow) | A week of battery readings |
| **3. Cutover** | Engine's verdicts become the rows; `named/likely/unsure/stranger`; today's look; Gemini only single-frame for packages/descriptions; This is… enrols embeddings; Not X | New labels in the log and chat; cost drops to < $1 | Migration (verdict, track, method, quality columns); owner applies; capability file + ledger |
| **4. Learning UX** | Enrolment walk; recurring-unknowns card; quality badges; per-rule "include unsure" switch | New buttons and a card on the Security tab | Capability file + ledger |

Protected paths: none of this touches `src/security`, the action layer or
`services/initiative/`. The `sighting_alert` trigger keeps working on rows as
today. If any phase turns out to need a protected file, it stops and asks.

## 7. Decisions for the owner

1. **Approve recommendation B** (local identity on BT-ONE; Gemini only for packages and descriptions, no gallery photos sent).
2. **Children's templates:** face + body templates for the children, kept only on BT-ONE, or body-only. **Decided 2026-12-07: face + body** ("children footage is fine on my property").
3. **Stranger alerts and "unsure":** should a stranger rule also fire on `unsure` (proposed default: yes, worded differently, switchable per rule)?
4. **Capture:** a short clip per person event (better accuracy, more battery) or a 3-snapshot burst. Measured in phase 2 either way.
5. **Descriptions** of unknown vehicles and animals: Gemini (one frame, < $1/mo) or local `qwen2.5vl:7b` ($0, fully offline).
6. **Eval set retention:** keep ~400 labelled crops/frames beyond 30 days as the yardstick (starred, deletable).
7. **Model licences:** face models in the InsightFace family are licensed for non-commercial use, which fits a household. OK, or prefer permissively licensed alternatives at some accuracy cost.
