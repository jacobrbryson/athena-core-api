# Security stances

**Status: [version 1](#version-1-no-router-needed) built 2026-12-26
(`src/services/securityStance/`), migration 0146 and deploy pending; the rest is
design only.** On 2026-12-26 the owner decided to go ahead without the router.
The rest of this document is the full design version 1 grows into. Open questions are marked
**OPEN** and collected at the end.

A household-wide setting, picked under Companion → Property → Security, that
tells every part of Athena how watchful to be right now. Four stances, from
calm to the most intense:

| Stance | When | One-line intent |
|---|---|---|
| **Home** | Family home, normal day | Today's behaviour. |
| **Elevated** | The owner is away, others may be home | Watch closer, tell the owner about anything unusual. |
| **Locked Up** | Everyone is away | Tell the owner about **every** change. |
| **LOCK DOWN** | An unknown emergency: cyber, civil unrest, break-in, no one knows | Assume nothing outside the house can be trusted or reached, and keep working anyway. |

The design principle for LOCK DOWN comes straight from the owner's framing:
the threat is unknown, so the stance does not defend against one threat. It
makes the house **self-sufficient**: local processing, local evidence, local
presence, a way to account for every person, with outside links used only
when they are available and trusted.

## Version 1: no router needed

Everything here uses sources Athena already has: cameras, sightings, Nest, the
Guardian sweep, the outage watch and phones that share location.

| | Home | Elevated | Locked Up | LOCK DOWN |
|---|---|---|---|---|
| **Camera alerts** | As today | Every unknown person or vehicle | Every person, vehicle and motion event | Same as Locked Up |
| **House alerts** | As today | + a camera, thermostat or the bridge going offline | + every thermostat change Athena sees | Same as Locked Up |
| **Garage check** | Nightly sweep | + once on entering | + once on entering, then rechecks of anything open | Same as Locked Up |
| **Clips** | On request | On request | A short clip of each unknown person | A short clip of each person |
| **Family check-in** | No | No | No | "I'm safe / I need help" to everyone in the household |
| **To lower it** | n/a | An authorized adult | The owner | The owner, with a fresh sign-in |

**What version 1's LOCK DOWN does not do.** It does not cut the internet, run
Athena locally, find unknown devices on the Wi-Fi or keep phone locations in the
house. The approval card and the banner must say so: "This does not disconnect
the internet. Alerts still depend on it." If the house loses its connection,
Athena can say only that it went quiet.

### Finding it and changing it

It must never be buried in settings.

- **See it:** the current stance is a labelled button at the top of Property →
  Security, and a chip on Home whenever it is above Home. Tapping either opens
  the four choices.
- **Ask:** "lock the house up", "we're leaving for the weekend", "what's the
  house set to?"
- **Athena suggests it:** in conversation, or as a card on Home, with her
  reason: "Your calendar has everyone at the lake until Sunday. Switch to Locked
  Up?" She may also suggest going back to Home when people return. A suggestion
  never changes the stance. After **Not now**, she doesn't repeat it for the same
  trip.
- **Always one approval card,** listing what will change and any planned end. At
  the planned end she asks whether to lower it; it never lowers itself.

### Who is home, without the router

A suggestion can use the calendar and phones that already share location. The
phone reports only "arrived home" or "left home", with no trail. Location sharing
is adults-only today, so children count as **unknown**, never as away, until the
owner and family choose otherwise. Unknown is shown as unknown, and version 1
never suggests Locked Up on phone signals alone if anyone's status is unknown;
it asks "Is everyone out?" instead.

### Before building version 1

1. **Owner's explicit OK for the action layer:** one new action to change the
   stance, never standing in version 1.
2. **Quiet hours:** until the owner says otherwise, pushes wait for quiet hours
   to end, in every stance. Since 2026-12-27, by the owner's choice, one thing
   doesn't wait: "I need help" in the LOCK DOWN check-in. See the open question
   below for camera alerts.
3. **Automatic clips are new.** Security currently promises that images and clips
   are captured only on request or by a Guardian check. The approval card must
   name automatic clips, and that text must change with the feature. Clips and
   battery cameras also need a real test, since clip recording was untested when
   its capability file was written.
4. **Motion with nobody in frame** must reach the server as its own event for
   "every motion event" to be true; confirm this in the bridge.
5. **The check-in** is the same piece as the
   [family rally plan](family-rally-plan.md) check-in. Build it once.

## What a stance is (and is not)

- **One row per household** with the current stance, who set it, when, why,
  and an optional planned end. Every change is appended to a history table and
  to `athena_access_audit`.
- **A bundle of settings**, not a new execution path. Each physical or
  network effect of a stance (router rule, recording mode, model policy,
  thermostat hold) is an **action-layer proposal** (`services/actions/`,
  protected) that goes through propose → confirm → audit like any other.
  Entering a stance shows one approval card listing the actions it will take.
  Athena has no way to switch the house by herself.
- **Visible to everyone it affects.** Every family member's phone shows the
  current stance and that presence is being used. Nothing happens silently.

### Full stance matrix (beyond version 1)

| | Home | Elevated | Locked Up | LOCK DOWN |
|---|---|---|---|---|
| Camera sightings alert on | strangers at the door | every person or vehicle | every motion event | record everything |
| Notifications | as today | unknown people, doors, garage | **every change**: cameras, thermostat, lights, devices offline, network | every change; quiet hours **OPEN** |
| Garage/door sweep | nightly (Guardian Engine) | nightly + on departure | on arming, then periodic rechecks | continuous while active |
| Anomaly scanning | baseline | moderate | tight | anything off-baseline |
| Model routing | smart | smart | smart | **local only** |
| Location upload | normal | normal | normal | **to the house only**, never the cloud |
| Network | normal | normal | normal | **internet cut except Tailscale** |
| Evidence | on request (as today) | on request + sightings | sightings + key clips | everything, local + encrypted off-site copy |
| Lowering it needs | anyone in the household | the owner | the owner | the owner + a second check |

## Changing stance

- **Manual** from the Security tab or chat ("we're all leaving, lock it up").
- **Suggested** by presence or an anomaly: "Every phone just left home. Switch
  to Locked Up?" A suggestion is a proposal card, never a switch.
- **Raising and lowering are different.** The owner may grant a standing
  approval for specific *raises* (e.g. Home → Locked Up when the last phone
  leaves). *Lowering* never has a standing approval: someone holding a stolen
  phone must not be able to disarm the house. Lowering out of LOCK DOWN also
  needs a second check (**OPEN**: PIN, second adult, or a fresh sign-in).
- Learned behaviour (anomaly scores, appraisals) may *propose* a raise. It never
  raises, lowers, or holds a stance by itself.

## Notifications: "every change"

The owner's no-budget rule (2026-09-19) already says nothing is dropped. Locked
Up and LOCK DOWN make that explicit at the source: every state change from a
connected, consented device becomes its own nudge. Each one has its own collapse
key, and nothing is filtered to "most important only".

Delivery follows the **Guardian Engine's footing** (`athena_nudge` +
`push.deliverNudge`, the configuring adult's own alert), **not** Initiative.
`services/initiative/` is protected and needs no change for this. Quiet hours
**hold** pushes as they do everywhere. Whether LOCK DOWN (or Locked Up) should
push *through* quiet hours, as `freeze_risk` does, is the owner's decision
(**OPEN**). If yes, the owner must explicitly authorize it, and it is recorded
in AGENTS.md like the `freeze_risk` exception.

## Presence layer

Answers "who is home, and where is everyone?". Used to suggest stance changes,
to catch mismatches, and to account for people in LOCK DOWN.

**Scope (owner, 2026-11-14): everyone in the household is tracked. All devices
are Android.**

| Signal | Source | Notes |
|---|---|---|
| Wi-Fi association (later) | Router client list | Not in version 1. The most reliable signal; needs nothing on the phone. Also gives a **device inventory**: an unknown device joining while everyone is away is a top-tier anomaly. Needs router access (**OPEN**: router make/model). |
| Phone location | Companion APK geofences + silent-FCM fix (reuses place reminders and travel distance) | Android keeps revoking "Allow all the time"; the app must watch that permission and report losing it, never go quiet (see the place-reminders lesson from 10-24). |
| Watches | WHOOP over BLE (exists), plus any watch on home Wi-Fi | A second presence signal. Using **heart rate** for anomalies would reverse the owner's 09-29 "plain store, no trigger" decision (**OPEN**). |
| Mismatches | Derived | e.g. a phone away while its owner's watch joins home Wi-Fi, or every phone away but motion in the garage. Plain code, no model. |

Rules:

- Presence feeds stances and anomalies only. It is **not** a browsable
  location history.
- Data collected because of a higher stance expires when the stance is lowered.
- Children's presence data never enters `athena_mind` (existing dreaming rule).
- Every person's phone shows that they are included.

## Anomaly scanning that scales with the stance

Athena keeps a **household baseline**: usual comings and goings by person and
hour, normal camera activity by hour, usual thermostat changes, the set of
devices normally on the network, normal power draw (once there is a UPS or
solar).

| | Home | Elevated | Locked Up | LOCK DOWN |
|---|---|---|---|---|
| Checks run | on events + nightly | + on each arrival or departure | + every 15–30 min | continuous |
| How unusual before alerting | large | moderate | small | any deviation |
| Sources | cameras, Nest | + presence | + device inventory, offline devices, power | + network traffic patterns |

- **No frequent schedulers** (owner rule). Raising the stance books a
  time-limited chain of Cloud Tasks, and lowering it cancels them. Home mode
  costs what it costs today.
- **Cheap checks are code** (wrong device, wrong place, motion with nobody
  home), so they still work when the only model is a small local one.
- Model reads (e.g. "is this camera frame normal for 3 AM?") use the heavier
  model in higher stances, which in LOCK DOWN means the local one.
- An anomaly **proposes** a stance raise. It never switches.

## LOCK DOWN in detail

### 1. Local Athena on BT-ONE
Local-only *models* are not enough if Cloud Run, GCP or the internet are gone
or compromised. LOCK DOWN needs a small **local Athena** on BT-ONE (already the
Eufy bridge host and Ollama box) that takes over: chat over the home LAN,
cameras through the bridge, presence from the router, alerts to phones on the
LAN or tailnet. The cloud Athena becomes a fallback. Foundation: the model
contingency work (2026-11-14: Ollama gate, smart routing). **This is the
largest build in the feature.**

### 2. Network
A router allowlist lets only Tailscale out (control plane + DERP relays + direct
UDP), so the owner can still reach home while any internet exists. With no
internet at all, everything keeps working on the LAN. Known side effects:

- Nest control stops (SDM is cloud-only).
- Google Home and the porch light's cloud stop working. Local Tuya control
  through the bridge sidecar still works.
- Pushes through FCM stop. Phones hear from local Athena only over LAN or
  tailnet.
- Family Wi-Fi loses the internet. Phones keep cellular, and 911 is
  unaffected.

### 3. Evidence
Everything records to encrypted local disk on BT-ONE. When an outside link is
up *and trusted*, an encrypted copy goes to `athena-security-media`, so a stolen
box does not take the evidence with it. If the link is not trusted, uploads
queue until the owner approves.

### 4. Location
Phones keep tracking but report **to the house only** (LAN or tailnet), never
to the cloud. The last known location of each person is cached locally, so
Athena can say where everyone was last seen even if everything goes dark.

### 5. Family check-in
Entering LOCK DOWN puts a full-screen **"I'm safe / I need help"** prompt on
every phone. Athena tracks who has answered and escalates anyone who hasn't
(repeat prompt → owner alert with last known location). In an unknown emergency
this is how the owner learns whether everyone is OK.

### 6. Power
See below. On battery, local Athena drops to a smaller model and sheds load.

### 7. Getting out
Lowering needs the owner + a second check. A **recovery script on BT-ONE**
restores the router rule if LOCK DOWN locks Athena out of the router. There is
never a timer that unlocks the house by itself.

## Power (owner: no UPS yet; wants UPS, maybe solar)

- **Two UPS tiers.** Network gear (modem, router, HomeBase, PoE switch,
  ~30–60 W) on a mid-size unit for hours of runtime. This matters most. BT-ONE
  (a GPU box, 300–500 W under inference) on its own larger unit, good for
  minutes. Pure sine wave, USB data.
- **Monitoring:** USB into BT-ONE, read through NUT (Network UPS Tools), local
  only. On battery = anomaly + proposed raise. Runtime left is shown on the
  Security tab and in every LOCK DOWN alert. Clean BT-ONE shutdown before the
  battery is empty, with the network UPS kept up longest.
- **Solar/battery:** the system must have a **local API**, or Athena goes blind
  exactly when it matters. Victron (Modbus/MQTT) fits best, Enphase IQ Gateway
  works, Powerwall's local API is limited, and portable stations are mostly
  cloud-only. With one, Athena shows solar input, charge and hours of autonomy,
  and in LOCK DOWN sheds load (thermostat hold, fewer recording cameras,
  smaller model).

## Protected areas this touches

| Area | Why | Needs |
|---|---|---|
| `services/actions/` | Each stance effect is a new action (router rule, recording mode, model policy, thermostat hold, check-in prompt) | Owner's explicit OK to add the actions. None of them standing except owner-granted raises. |
| `services/initiative/` | Avoided: alerts use the Guardian Engine nudge path | Nothing, unless the owner wants stance alerts to pierce quiet hours |
| Provider adapters / tailnet proxy | Local Athena and router control are new token-consuming or tailnet paths | Guarded adapters, owner's OK |
| Docker/deployment | Local Athena is a new deployable on BT-ONE | Owner's OK; non-root image, root-owned code |

## Build phases (value first)

1. **Version 1, no router.** The stance row, history, picker, Home chip, chat and
   suggestions, per-stance alerts, garage checks, clips and the LOCK DOWN
   check-in. Existing sources only.
2. **Presence.** Phone home/away with a permission watch and a family-visible
   indicator.
3. **Anomaly scanning.** Baseline, code checks, per-stance Cloud Task chains,
   proposed raises.
4. **Power.** UPS via NUT on BT-ONE, then solar if bought.
5. **Router, once known.** Wi-Fi presence, device inventory, and the internet
   allowlist with its recovery script.
6. **Full LOCK DOWN.** Local evidence + encrypted off-site copy, house-only
   location, then local Athena on BT-ONE.

Each phase ships with its capability file and LEDGER line
(`docs/capabilities/`).

## Open questions

- **Quiet hours:** should camera alerts push through them in Locked Up and LOCK
  DOWN? Recommended: yes, for people and vehicles only, because an alert about
  someone at an empty house is little use in the morning. Needs the owner's
  explicit yes, recorded in AGENTS.md.
- **Router make/model.** No longer blocks version 1. Needed for Wi-Fi presence
  and the internet cutoff.
- **Second check** for lowering out of LOCK DOWN: version 1 assumes a fresh
  sign-in; a PIN or second adult could be added.
- **Elevated:** version 1 assumes it is set by hand for any reason. Should it
  change anything the family at home sees?
- **Heart rate** as an anomaly source (reverses the 09-29 decision)?
- **UPS/solar** choices, once bought.
