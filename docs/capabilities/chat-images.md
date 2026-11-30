---
id: chat-images
title: Making and editing images
summary: I can make and edit images right in our chat, including redesigning a screenshot you attach.
where: Chat → just ask, or the … input menu → Create an image; attach with the picture button in the message box
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [image, images, draw, drawing, picture of, redesign, mockup, mock up, logo, poster, illustration, screenshot, edit this, make me a, transparent background, wallpaper, chatgpt]
---

## What I can do

Ask me to draw, design, mock up or edit something and I make it in our chat,
using OpenAI's image models. It usually takes ten seconds to a minute or two.

Attach up to eight screenshots or photos to a message and tell me what you
want: "redesign this to look more like that", "put this logo on that mug",
"what's wrong with this layout?". I look at them before I answer, so you can
also just ask about them. Keep going from there: "darker", "now without the
sidebar", "try again" all work on what's already in the conversation.

Open any image to download it, use it in your next message, delete it, or
**Select area**: paint over part of it and say what should change there.

## Where to find it

In **Chat**, just ask. To attach images, use the **picture button** in the
message box, paste them, or drop them on the conversation.

For more control, **… input menu** (left of the message box) → **Create an
image**: choose the shape, the quality, how many (up to four) and a transparent
background. **… input menu** → **Your images** has everything I've made for you.

## When it doesn't work

- **"OpenAI's safety filter turned this one down."** Reword it, or use a
  different source image.
- **"It stopped partway through."** The server restarted while I was drawing.
  Press **Try again** on it.
- **An image won't attach.** Use a PNG, JPEG or WebP. Some phone photo formats
  (HEIC) can't be read in every browser.
- **"There are already several on the go."** I make up to eight at a time; wait
  for one to finish.

## Limits

- Your request, the images it works from and the result go to OpenAI to make
  it, and images you attach go to Google so I can see them. I keep attached and
  made images privately until you delete them.
- Deleting an image is permanent. It doesn't undo copies you downloaded.
- Fine print: small text and exact positions can come out wrong, and an edit
  can shift things you didn't ask about. Select area helps but isn't exact.
- Still images only; no video or animation.
- The Android app can't download images yet; use the website for that.
- Not in live conversation, where I can't make or see images.
- It needs the page to stay open, or to be opened again soon, while I draw.

## Under the hood

- Routing: an optional `make_image` field, added to the reply schema in
  `src/controllers/gemini.js` only for an adult on their own session. Prompt
  block, reference checks and the composer's mode: `src/services/chatImages/request.js`.
- Drawing: `src/services/chatImages/studio.js` → `llm.studio()` →
  `studio()` in `src/services/llm/adapters/openaiCompat.js` (Responses API,
  forced `image_generation` tool, `store: false`, access checked there).
  Models: `OPENAI_STUDIO_MODEL`, `OPENAI_STUDIO_IMAGE_MODEL` in
  `src/services/llm/config.js`.
- Storage: `src/services/chatImages/store.js`, private bucket `CHAT_IMAGE_BUCKET`
  (default `athena-chat-images`), migration 0131. Readable by the owner or anyone
  who can see a message showing it. Setup: `../deploy/scripts/setup-chat-images.ps1`.
- Routes: `src/routes/chatImages.js`; `POST /message` takes `images`,
  `imageMode`, `imageEdit` (`src/controllers/message.js`).
- Frontend: `../../../companion/src/components/ChatImages.tsx`,
  `../../../companion/src/athena/useImageDraft.ts`, `../../../companion/src/api/chatImages.ts`.
- Notes: Gemini refuses the whole reply schema once it has too many states.
  Check a schema change against the live API; the unit tests can't see it. The
  client polls the image row, so nothing depends on the socket. The row's
  `started_at` is the attempt's token, so a late attempt can't overwrite a retry.
- Tests: `src/services/chatImages/chatImages.test.js`, `src/services/llm/studio.test.js`.
