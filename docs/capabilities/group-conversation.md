---
id: group-conversation
title: Group conversation
summary: Talk with me out loud with other people in the room; I tell the voices apart, and keep someone's words only if they agree.
where: Chat → … input menu → Group conversation (beta, desktop browsers), or ask for one during a live conversation
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [group conversation, group chat out loud, several people, more than one person, multiple people, who is talking, tell voices apart, recognize voices, different voices, my friends are here, talk with all of us, consent to my voice being recorded, everyone here]
---

## What I can do

In a group conversation I talk with several people around one microphone and
keep track of who said what, even when I don't know their names. I answer when
I'm spoken to, and stay out of it when you're talking to each other.

I start by saying what I do. Any grown-up who is happy for me to keep and
remember what they say tells me: "I, Marcus, consent to my voice being
recorded", with their own name. From then on their words are saved in the chat
under their name, and what they tell me about themselves goes with what I know
about that person, not about you. They can take it back at any time by saying
they don't consent. From anyone who hasn't said it, I save and remember nothing,
though I still follow what they say while we talk.

Above the message box you see each voice I hear: Voice A, Voice B, or a name.
Tap yours and choose **That's me**. Then your words are saved as yours, and I
can look up your calendar and the rest when you ask. If anyone else asks for
something private of yours, I say no.

When someone asks me to do something, I put a card on the screen for you to
approve. Nobody's voice approves it, not even yours.

## Where to find it

Open Chat in a desktop browser. Open **Input**, the **…** button to the left of
**Tell Athena…**, and choose **Group conversation**. Or say "start a group
conversation" while we're already talking. The first time takes a few seconds
longer while your browser loads what I use to tell voices apart (about 30 MB).

Choose it again, or tap **Group: listening**, to stop. I also stop after five
quiet minutes, or when you switch to another tab.

## When it doesn't work

- **It says "Not sure who that was":** I'd rather not guess. A few words, two
  people at once, or someone far from the microphone can be too little. A full
  sentence usually settles it.
- **Someone agreed but still shows "not saved":** I didn't catch the sentence.
  They can say the whole thing again, with their name.
- **One person shows up as two voices:** that can happen early on. I join them
  once I'm sure, unless one of them already has a name.
- **I won't read your calendar:** tap your own voice and choose **That's me**,
  then ask again.

## Limits

- Desktop browsers only for now, not the phone app.
- I don't recognize anyone from one conversation to the next. How each voice
  sounds stays in your browser and is erased when the conversation ends, so
  people agree again next time.
- Voices that are very alike can be mixed up now and then, and I'm better with
  two or three people than with more. I haven't been tried with children's voices.
- Children are welcome with a grown-up there, but I keep nothing they say. If a
  voice is a child's, tap it and choose **This is a child**.
- If I repeat something a person said while answering you or someone who agreed,
  my answer is saved with the chat.
- While it's on, what everyone says goes to Google as audio so I can hear it,
  and each stretch of speech is sent to be written down. I keep words, not sound.
- I don't bring up what I know about you, or our earlier chats, with others there.

## Under the hood

**Never sent to a model.**

- Why: Gemini Live can't tell voices apart (2026-12-12: miscounted, swapped who
  said what), but follows a text note `[voice B]` sent during the speech. Its
  own input transcript drops or misplaces sentences in quick back-and-forth, so
  each stretch is transcribed separately.
- Browser: `../../../companion/src/athena/group/` — `fbank.ts` (Kaldi log-mel),
  `listener.ts` (stretches, speaker changes, `VoiceBook` letters),
  `voices.worker.ts` (CAM++ via onnxruntime-web; weights stored half precision,
  `../../../companion/public/voice/models/voices-campplus-1a.onnx`, WeSpeaker VoxCeleb),
  `voices.ts`; used by `../../../companion/src/athena/liveConversation.ts` with
  `group: true`; strip in `../../../companion/src/components/GroupVoices.tsx`.
- Backend: `src/services/live/group.js` (prompt block, `agreement()` consent
  sentence in code, `heard`, `saveHers`, `tap`, `learn`), `src/services/live/index.js`
  (`room`, `groupId`; `stay_quiet` and `start_group` tools; `act` with
  `askFirst`, `lookUp` with `onlyPublic`).
- Routes: `POST /api/v1/live/group/heard | voice | merged | end`; `groupId` and
  `voice` on `/live/tool` and `/live/turn`.
- Data: migration 0138 — `live_group_voice` (letter, name, consent words and
  time; no voiceprints) and `message.voice_id` (not the owner's words: skipped
  by `memoryStore/extract`). Names ride in the text as "[Marcus said] …".
- Learning: at the end, or the nightly job's `group_voices` step.
- Tests: `src/services/live/group.test.js`, `live.test.js`, and
  `npm run test:voices` in companion.
