---
id: hands-free
title: Hands-free on your phone
summary: On the Android app you can say "Hey Athena" and just talk — screen off, phone in a pocket — and I answer out loud.
where: the ⋯ menu (top right) → Phone & car → Hands-free (Android app only)
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [hands free, hands-free, wake word, hey athena, say your name, always listening, listen for, while running, on a run, biking, mountain biking, earbuds, voice, talk to you without]
---

## What I can do

In the Android app you can turn on hands-free. Then you just talk to me —
"Hey Athena, what time is it?" in one breath works, or say "Hey Athena", wait for the
chime, and then ask. The screen can be off and the phone in your pocket.

My name on its own doesn't wake me, so you can talk about me without setting me
off — it has to be "Hey Athena".

Saying "Hey Athena" starts a live conversation — you can start talking right after
the chime, I'll catch it while I connect — and we just talk, back and forth,
without saying it again, and you can cut in while I'm talking. Your music
pauses while we talk. It ends when you say goodbye or "that's all", or after ten
seconds with nobody talking (twenty in the car), and then I go back to waiting for "Hey Athena". A short "yeah" or "no" doesn't end it. While
we talk I can look things up and do things you ask for — asking is approving.
With **Only my voice** on, I only do things when it's your voice asking.
While I look something up or think you hear "I'll check your calendar", "hmm"
or "still looking" straight away; those are recordings kept in the app.
"Hey Athena, skip" and the other music words still work instantly, without a
conversation.

The hands-free notification has a **Talk now** button that does the same as
saying "Hey Athena", and while we're talking it turns into **Stop talking**,
which ends the conversation right away (hands-free stays on and I go back to
waiting for "Hey Athena").

It's built for being on the move — a run, a ride — so I talk, I don't show:
no lists, nothing you'd need to look at.

When your question needs your calendar, WHOOP, email or heart rate, I
say so straight away — "Let me check your calendar." — while I read it,
then answer. A web search gets "Let me look that up.", something you told me
before gets "Let me think back.", and a question that needs several lookups
gets "Just a moment." The first time a particular line comes up it's silent while the
phone saves my voice for it; after that it plays instantly.

Listening for "Hey Athena" happens on the phone: until it hears that, nothing is
sent anywhere. Once it does, the live conversation sends what the microphone
hears, as sound, to Google (Gemini Live), until the conversation ends.

While it's on, Android shows a notification saying I'm listening, the whole
time. That's how you always know. If you leave it on and it stops — the phone
restarted, Android closed the app — it comes back the next time you open me.
If something goes wrong in the middle of a question you hear a low tone and I
keep listening.

## Where to find it

In the Android app: the **⋯ menu** → **Phone & car** → **Hands-free** →
**Listen for "Hey Athena"**. Android asks for the microphone the first time (and on
newer phones for notifications, so the listening sign can show). Stop it with
**Stop listening** in the same place, or from the notification.

Open the chat once on that phone before turning it on — hands-free joins the
same conversation.

## When it doesn't work

- **It doesn't react.** It needs "Hey Athena" — "Athena" alone or
  a long pause after "hey" isn't enough. Wind, heavy breathing and loud music make it
  harder; a quieter moment or earbuds with a mic help. Saying "Hey Athena" on its own
  and waiting for the chime is the most reliable way.
- **It heard me but didn't answer.** Signal on a trail drops; a low tone means
  I couldn't reach the server in time. I'm still listening — ask again when
  you're back in coverage.
- **"Open Athena and sign in again."** The phone's sign-in expired. Open the
  app and sign in; hands-free comes back on by itself.
- **It misheard what I said.** Some phones can't transcribe offline, and then a
  smaller offline model does it, which gets more wrong. The panel shows which
  one your phone is using.

## Limits

- Something that sounds very close to "Hey Athena" can still wake me.
- Needs the 2026-11-30 app or newer; older ones still wake on "Athena".
- Android app only — not the website, not iPhone.
- When you say it all in one breath, the question is transcribed by the
  smaller offline model, which gets more wrong than the phone's own recogniser.
  Pausing for the chime uses the better one where your phone has it.
- After a restart it waits for you to open the app — Android doesn't let an app
  start listening on its own in the background, and I wouldn't want it to.
- No signal means no answer — recognising my name works offline, answering
  doesn't.
- The "let me check…" line only names what I'm sure I'll need — at most two
  apps, plus your heart rate. I may quietly read a little more than I name.
- Heart-rate limit alerts are a separate switch — Phone & car → Heart rate
  (see heart-rate). They're spoken whether or not hands-free is on.

## Under the hood

- Live (2026-11-28, owner): `converse()` hands a wake to `LiveSession.java`
  (Gemini Live over `TinyWebSocket.java`, its own RFC 6455 client; mic 16 kHz
  through `openMic()`/EchoCancel, voice 24 kHz on `CarAudio.playback()`;
  `HandsFreeClient.live()` → `/api/v1/live/session|tool|turn`; ends on
  `end_conversation` after a clear goodbye or `LIVE_IDLE_MS` 10 s quiet (`CAR_IDLE_MS` 20 s with a car connected; `Level` = quietest tenth of 30 s); `act`
  refused on the phone when `Voiceprint.check` drops the last utterance).
  One-breath music words keep the old instant path. `LiveCallPath.java`
  (2026-11-28): MODE_IN_COMMUNICATION + USAGE_VOICE_COMMUNICATION playback +
  VOICE_COMMUNICATION mic with EchoCancel for the whole conversation, routed to
  BT/wired headset else the loudspeaker; leaves routing to CarAudio in the car;
  logcat "call path on/off", "live audio: call path, echo cancelled".
  The mic starts at the chime and the connection opens beside it; audio heard
  before it's open waits in `pending` (≤ 15 s) and is sent first, in order
  (also during a reconnect). At the end `LiveSession.Stats` goes to
  `POST /api/v1/live/report` → Cloud log `[live] phone report` (connectMs,
  bufferedMs, callPath, turns, interruptions, gateOpens, echoMean/Max,
  firstSoundMs, endedBy, reconnects, lookups, actions — no audio, no words). Pref `live` (default true)
  in `athena_hands_free` switches back to the old turn-by-turn path.
  Notification buttons (2026-12-02, owner): `ACTION_TALK_NOW` sets `talkNow`
  (only while `state` is "waiting"), which `waitForWakeWord` returns as a bare
  name (""); `ACTION_STOP_TALKING` sets `stopTalking` (only while "live"),
  which the LiveSession `stopping` supplier ORs in. Needs an APK rebuild.

- Native: `../../../native-runtime/AndroidCompanion~/AthenaDashboard.androidlib/java/com/orcwood/athena/dashboard/HandsFreeService.java`
  (microphone foreground service: energy gate → Vosk grammar `WAKE_GRAMMAR`:
  "hey athena" plus decoys; `heardName` needs "hey" ≤ 0.8 s before "athena" at conf ≥ 0.75, 0.55 over music; the utterance is buffered, so "hey athena <request>" in one breath is re-transcribed free-form and split after the last "athena" (≥ 2 words, else chime → Android on-device `SpeechRecognizer`, else Vosk free-form). A failed turn plays NACK and keeps listening; only sign-out/stop ends it. `enabled` pref + `resumeIfEnabled()` in DashboardActivity.onResume restarts it; PARTIAL_WAKE_LOCK while running;
  never a cloud recogniser) and `HandsFreeClient.java` (the chat's own
  `POST /api/v1/message`, poll `GET /api/v1/message`, `POST /api/v1/speech`, with the
  WebView's `companion_session` cookie — no new route or credential).
- Model: `vosk-model-small-en-us-0.15` (Apache-2.0), fetched by
  `../../../native-runtime/Tools/Install-AndroidCompanion.ps1` with a pinned SHA-256
  into the androidlib's `assets/`; unpacked to app storage on first use.
- Panel: `../../../companion/src/components/HandsFree.tsx`; bridge calls
  `handsFreeStatus` / `handsFreeStart` / `handsFreeStop` in `DashboardActivity`.
  The open chat skips voicing replies while hands-free runs (`../../../companion/src/native/handsFree.ts`),
  or she'd speak twice.
- Filler: `HandsFreeClient.converse` sends `companion.filler: true`; `/message`
  returns `filler { key, text }` from `src/services/toolIntent.js` (Jev guess,
  ≤ 800 ms, adults only; `fillerLine` picks one source's line, "Just a
  moment." for several lookups, or nothing). `HandsFreeService.sayFiller` plays it from
  `AthenaVoice`'s text-keyed cache on its own thread while the reply is polled
  and voiced; an uncached line is fetched in the background (silent that
  once). The reply prompt gets `# Already said` so she doesn't repeat it.
- Reply voice: the reply is split by `../../../native-runtime/AndroidCompanion~/AthenaDashboard.androidlib/java/com/orcwood/athena/dashboard/SpeechChunks.java` (a port of companion's `speechChunks.ts`), the first part cut to its opening clause when the first sentence runs past 70 characters, every part fetched from `/speech` at once (`voiceFetches`, 4 threads), and she starts on the first; `AthenaVoice.playParts` plays them as one AudioTrack stream under one audio-focus request, so music stays ducked between sentences. The first part failing fails the turn (NACK); a later part failing is skipped. Turn timing `voice` is the first part ready.
- Prompt: `companion.handsFree` in `parseMessageContext` (`src/controllers/message.js`)
  → the HANDS-FREE rule in `buildAdultCompanionPrompt()`.
- "Hey Athena" test (11-30, desktop Vosk, the APK's model, SAPI voices, clean): 60/60 hits; false wakes on
  a hard sound-alike set 33/180 vs 114/180 for the old "Athena" rule, bare "Athena" sentences among them. Real voices untested.
- Old wake test (09-29, Windows SAPI voices, clean audio): 6/6 "Athena" phrases hit,
  0/10 negatives incl. "Arizona", "arena", "tuna", "Anthony and Tina". Real wind is untested.
