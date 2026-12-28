const messageService = require("../services/message");
const sessionService = require("../services/session");
const { extractIp } = require("../helpers/utils");
const { decodeGuardianFromRequest } = require("../helpers/guardianToken");
const guardianAuth = require("../services/guardianAuth");
const { resolveCallerProfileId } = require("../helpers/callerIdentity");
const { audienceForProfile } = require("../services/audience");
const { processAiResponse } = require("./gemini");
const toolIntent = require("../services/toolIntent");
const perfTrace = require("../services/perfTrace");
const { isEcho } = require("../services/echo");
const missionService = require("../services/mission");
const gameService = require("../services/game");
const chatThreads = require("../services/chatThreads");
const guardianMissions = require("../services/guardianMissions");
const { context: accessContext } = require("../security/access");
const consent = require("../services/guardianMissions/consent");
const chatImages = require("../services/chatImages/store");
const imageRequest = require("../services/chatImages/request");
const {
  broadcastToGuardian,
  broadcastToAdventure,
} = require("../websocket/wsServer");

// How long after her reply a hands-free turn is checked for being an echo of
// it. The follow-up window itself is shorter; this allows for slow polling.
const ECHO_WINDOW_MS = 90_000;

const trimStr = (v, max) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

/**
 * Extract the optional client-supplied prompt context from a message body.
 * `guardian` personalizes Athena (non-sensitive: a display name + adventure she
 * already knows). `onboarding` carries the scripted line she just said plus the
 * first/returning flag so the AI can drive the first-contact exchange.
 */
function parseMessageContext(body = {}) {
  const guardian = body.guardian
    ? {
        displayName: trimStr(body.guardian.display_name, 80),
        adventureKey: trimStr(body.guardian.adventure_key, 64),
        city: trimStr(body.guardian.city, 120),
        // linkedProfileId is deliberately NOT read from the body — it
        // selects whose memories and connected accounts Athena reads.
        // It is filled in below from the verified session token.
        linkedProfileId: null,
      }
    : undefined;

  const onboarding =
    body.onboarding && typeof body.onboarding === "object"
      ? {
          priorAthenaLine: trimStr(body.onboarding.priorAthenaLine, 600),
          firstContact: Boolean(body.onboarding.firstContact),
          // Scripted story beat this reply answers. Whitelisted — an
          // unrecognized beat falls back to the default first/returning nudges.
          beat:
            body.onboarding.beat === "ratatouille_alarm"
              ? "ratatouille_alarm"
              : undefined,
        }
      : undefined;

  // Active-mission steering, sourced from the Guardians app's missions.json.
  // `pendingFamilies` lets Athena name the families still to reach out to.
  let mission;
  if (body.mission && typeof body.mission === "object") {
    const directive = trimStr(body.mission.directive, 800);
    if (directive) {
      const pendingFamilies = Array.isArray(body.mission.pendingFamilies)
        ? body.mission.pendingFamilies
            .map((f) => trimStr(f, 80))
            .filter(Boolean)
            .slice(0, 20)
        : [];
      mission = {
        id: trimStr(body.mission.id, 80),
        title: trimStr(body.mission.title, 120),
        directive,
        pendingFamilies,
      };

      // Convergence (Mission 2) extras: the family's own piece, progress,
      // and — once complete — the revealed destination.
      const fragment = trimStr(body.mission.fragment, 120);
      if (fragment) mission.fragment = fragment;
      if (
        body.mission.reporting &&
        typeof body.mission.reporting === "object"
      ) {
        const reported = Number(body.mission.reporting.reported);
        const total = Number(body.mission.reporting.total);
        const pending = Array.isArray(body.mission.reporting.pending)
          ? body.mission.reporting.pending
              .map((f) => trimStr(f, 80))
              .filter(Boolean)
              .slice(0, 20)
          : [];
        if (Number.isFinite(reported) && Number.isFinite(total)) {
          mission.reporting = { reported, total, pending };
        }
      }
      mission.complete = Boolean(body.mission.complete);
      mission.decrypted = Boolean(body.mission.decrypted);
      const destination = trimStr(body.mission.destination, 160);
      if (destination) mission.destination = destination;
    }
  }

  // Signal Decoder lifetime count — a pure flavor data point so Athena can
  // acknowledge the Guardian's decoding help. Never gates or advances anything.
  let decodes;
  if (body.decodes && typeof body.decodes === "object") {
    const total = Number(body.decodes.total);
    if (Number.isFinite(total) && total > 0) {
      decodes = { total: Math.min(Math.floor(total), 100000) };
    }
  }

  // Companion-app surface context: which device Athena is on, whether the
  // person is driving (short spoken replies), and their timezone (so memory
  // recall reads "yesterday" in their local day).
  let companion;
  if (body.companion && typeof body.companion === "object") {
    const device = ["web", "android", "car"].includes(body.companion.device)
      ? body.companion.device
      : "web";
    const tz = trimStr(body.companion.timezone, 64);
    let timezone = null;
    if (tz) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        timezone = tz;
      } catch {
        timezone = null;
      }
    }
    // handsFree: spoken to through the phone's wake word, most likely while
    // running or riding — the reply is heard, never read.
    companion = {
      device,
      driving: body.companion.driving === true,
      handsFree: body.companion.handsFree === true,
      // The client can play a "let me check your calendar, hmm…" clip while
      // she works. Only then does /message wait for the fast guess — anyone
      // else gets the reply-less acknowledgement exactly as fast as before.
      filler: body.companion.filler === true,
      // Conversation mode (companion useConversation): said aloud with the mic
      // left on, so the reply is heard first and should sound like talk.
      conversation: body.companion.conversation === true,
      // They talked over her last reply. `heard` is the client's estimate of
      // how far she got — their own client's words about her own reply, so it
      // is quoted to her as that and authorizes nothing.
      cutOff:
        body.companion.cutOff && typeof body.companion.cutOff === "object"
          ? {
              heard: trimStr(body.companion.cutOff.heard, 600) || "",
              singing: body.companion.cutOff.singing === true,
            }
          : null,
      timezone,
    };
  }

  return {
    guardian:
      guardian && (guardian.displayName || guardian.adventureKey)
        ? guardian
        : undefined,
    onboarding,
    mission,
    decodes,
    companion,
  };
}

/** Send one rpc to every open socket watching this session. */
function broadcastToSession(clients, sessionUuid, message) {
  const sessionClients = clients?.get(sessionUuid);
  if (!sessionClients) return;
  const payload = JSON.stringify(message);
  for (const ws of sessionClients) {
    if (ws.readyState === ws.OPEN) ws.send(payload);
  }
}

async function getMessage(req, res) {
  try {
    const ip = extractIp(req);
    const uuid = req.query.sessionId;

    if (typeof uuid !== "string" || !uuid.trim())
      return res
        .status(400)
        .json({ success: false, message: "Missing session UUID" });

    const callerProfileId = await resolveCallerProfileId(req);
    const session = await sessionService.getAuthorizedSession(uuid, {
      ip,
      callerProfileId,
    });
    if (!session)
      return res
        .status(404)
        .json({ success: false, message: "Session not found" });

    // Scoped to what this caller was present for — but only on a
    // profile-bound session, which is the only kind that has participants.
    // An anonymous session (or a legacy Guardians one not yet bound on
    // resume) carries no spans, and filtering by spans that do not exist
    // would hand back an empty transcript.
    await chatThreads.syncReminderUpdates(session.id, callerProfileId);
    await chatThreads.syncCodeUpdates(session.id, callerProfileId);
    const before = typeof req.query.before === 'string' ? req.query.before : null;
    const thread = typeof req.query.thread === 'string' ? req.query.thread : null;
    if (thread && (!callerProfileId || !await messageService.getReplyTarget(session.id, thread, callerProfileId))) {
      return res.status(404).json({ message: 'Thread not found' });
    }
    const chats = await messageService.getMessages(
      session.id,
      session.profile_id != null ? callerProfileId : null,
      { before, thread },
    );

    // Resolve old thread roots outside the most recent page, but only through
    // the same disclosure checks as a direct reply.
    const seen = new Set(chats.map((m) => m.uuid));
    for (const m of [...chats]) {
      if (m.reply_to_uuid && !seen.has(m.reply_to_uuid) && callerProfileId) {
        const root = await messageService.getReplyTarget(session.id, m.reply_to_uuid, callerProfileId);
        if (root) { chats.unshift({ ...root, thread_root_only: true }); seen.add(root.uuid); }
      }
    }
    res.json(await chatImages.attach(await chatThreads.hydrate(chats, callerProfileId)));
  } catch (err) {
    console.error("Error fetching chat:", err);
    res.status(500).json({ success: false, message: "DB error" });
  }
}

/**
 * GET /message/reply?sessionId&after&waitMs — wait for her reply to the
 * person's message `after`, answering the moment it is saved.
 *
 * 2026-11-05: the phone found her reply by fetching the whole transcript
 * every 0.7–2 s, so a reply sat unseen for up to 2 s before her voice was
 * even asked for. This holds one request open and checks a single indexed
 * row every REPLY_CHECK_MS instead. It answers { reply } — the message, as
 * GET /message would show it — or { reply: null } when the wait runs out,
 * and the phone asks again.
 */
const REPLY_CHECK_MS = 250;
const REPLY_WAIT_MAX_MS = 25_000;

async function waitForReply(req, res) {
  try {
    const ip = extractIp(req);
    const uuid = req.query.sessionId;
    const after = req.query.after;
    if (typeof uuid !== "string" || !uuid.trim() || typeof after !== "string" || !/^[0-9a-f-]{36}$/i.test(after))
      return res.status(400).json({ success: false, message: "Missing session or message" });
    const waitMs = Math.max(0, Math.min(Number(req.query.waitMs) || REPLY_WAIT_MAX_MS, REPLY_WAIT_MAX_MS));

    const callerProfileId = await resolveCallerProfileId(req);
    const session = await sessionService.getAuthorizedSession(uuid, { ip, callerProfileId });
    if (!session)
      return res.status(404).json({ success: false, message: "Session not found" });
    const viewer = session.profile_id != null ? callerProfileId : null;

    let gone = false;
    req.once?.("close", () => { gone = true; });
    const deadline = Date.now() + waitMs;
    for (;;) {
      const reply = await messageService.getReplyAfter(session.id, after, viewer);
      if (reply) return res.json({ reply });
      if (gone || Date.now() + REPLY_CHECK_MS > deadline) return res.json({ reply: null });
      await new Promise((resolve) => setTimeout(resolve, REPLY_CHECK_MS));
    }
  } catch (err) {
    console.error("Error waiting for a reply:", err);
    res.status(500).json({ success: false, message: "DB error" });
  }
}

/**
 * One turn, traced (services/perfTrace): the trace starts here and is
 * written once the reply is out — or as soon as the response finishes when
 * the turn never reaches a reply (refused, echo, error).
 */
function addMessage(req, res, clients) {
  const trace = perfTrace.start("message", {
    client: req.headers?.["x-athena-client"] || null,
  });
  if (!trace) return addMessageTurn(req, res, clients);
  res.once?.("finish", () => {
    if (!trace.fields.replying)
      trace.end({ outcome: "noReply", status: res.statusCode });
  });
  return perfTrace.run(trace, () => addMessageTurn(req, res, clients));
}

async function addMessageTurn(req, res, clients) {
  try {
    const ip = extractIp(req);
    const { sessionId, text: rawText } = req.body || {};
    const text = typeof rawText === "string" ? rawText.trim() : rawText;
    // Images they attached, and the composer's image mode or painted selection.
    const imageIds = Array.isArray(req.body?.images) ? [...new Set(req.body.images.slice(0, chatImages.MAX_PER_MESSAGE))] : [];
    const imageMode = imageRequest.parseMode(req.body?.imageMode);
    const imageEdit = req.body?.imageEdit && typeof req.body.imageEdit === "object" ? req.body.imageEdit : null;
    const withImages = imageIds.length > 0 || !!imageMode || !!imageEdit;

    if (typeof sessionId !== "string" || !sessionId.trim() || (!text && !imageIds.length))
      return res
        .status(400)
        .json({ success: false, message: "Missing UUID or message" });

    if (text && typeof text !== "string") {
      return res
        .status(400)
        .json({ success: false, message: "Message must be a string" });
    }

    perfTrace.mark("msg.received", { textChars: text?.length || 0 });
    const callerProfileId = await resolveCallerProfileId(req);
    const session = await sessionService.getAuthorizedSession(sessionId, {
      ip,
      callerProfileId,
    });
    perfTrace.mark("msg.session", {
      sessionUuid: session?.uuid || null,
      profileId: session?.profile_id ?? null,
      sessionMode: session?.mode || null,
    });
    if (!session)
      return res
        .status(404)
        .json({ success: false, message: "Session not found" });

    // No daily message cap. Every caller here has already passed the access
    // boundary (a verified Guardian or an owner grant), and the old "public"
    // per-session/per-IP limits only ever stopped Guardians — hands-free hit
    // the session one mid-conversation (owner, 2026-09-30).

    const ctx = parseMessageContext(req.body);
    // Who is talking this turn. On a shared session this is not the same as
    // session.profile_id, and Athena's history has to be built for the person
    // in front of her.
    ctx.speakerProfileId = callerProfileId ?? null;
    perfTrace.set({
      handsFree: !!ctx.companion?.handsFree,
      conversation: !!ctx.companion?.conversation,
      wantsFiller: !!ctx.companion?.filler,
      replyThread: req.body.replyTo != null,
    });
    if (req.body.replyTo != null) {
      if (!callerProfileId || typeof req.body.replyTo !== "string") {
        return res.status(400).json({ message: "Invalid reply target" });
      }
      const target = await messageService.getReplyTarget(session.id, req.body.replyTo, callerProfileId);
      if (!target) return res.status(404).json({ message: "Reply target not found" });
      ctx.replyTo = target.reply_to_uuid || target.uuid;
      const root = target.reply_to_uuid
        ? await messageService.getReplyTarget(session.id, ctx.replyTo, callerProfileId) : target;
      if (!root) return res.status(404).json({ message: "Reply target not found" });
      const [hydrated] = await chatThreads.hydrate([root], callerProfileId);
      ctx.replyPrivateProfileId = target.private_profile_id || root.private_profile_id
        || (hydrated.action ? callerProfileId : null);
      ctx.replyContext = JSON.stringify({ text: hydrated.text, action: hydrated.action || null });
      const threadHistory = await messageService.getMessages(session.id, callerProfileId, { thread: ctx.replyTo });
      ctx.replyContext += '\nRecent replies in this thread:\n' + JSON.stringify(threadHistory.slice(-20).map((m) => ({ is_human: m.is_human, text: m.text })));
    }
    // Verified guardian identity (from the forwarded session token) — used to
    // attribute in-chat mission reporting to the right family. Never trusted
    // from the body.
    ctx.guardianAuth = decodeGuardianFromRequest(req);

    // Which Athena profile this guardian is, resolved from the verified
    // token rather than the body. Older Guardians sessions were never bound
    // to a profile (the app has no profile_uuid to send), so without this the
    // guardian's own memories and connected accounts — calendar included —
    // are invisible to Athena in the Guardians console.
    if (ctx.guardianAuth?.guardian_id) {
      const linkedProfileId = await guardianAuth
        .linkedProfileIdForGuardian(ctx.guardianAuth.guardian_id)
        .catch(() => null);
      if (linkedProfileId) {
        ctx.guardian = { ...(ctx.guardian || {}), linkedProfileId };
      }
    }

    // The stop word works for anyone, agreed or not, and before anything else:
    // it stops missions, then the turn carries on as normal. Never blocks chat.
    const guardianId = ctx.guardianAuth?.guardian_id || null;
    const missionActor = await (guardianId
      ? consent.actorForGuardian(guardianId)
      : consent.actorForProfile(callerProfileId)
    ).catch(() => null);
    await guardianMissions
      .stopWordHeard(missionActor, text || "")
      .catch((err) => console.warn("[message] stop word failed:", err.message));

    perfTrace.mark("msg.stopWord");
    const chat = await consent.chatMayProceed({ guardianId, profileId: callerProfileId });
    perfTrace.mark("msg.consent");
    if (!chat.allowed) {
      return res.status(403).json({ success: false, consentRequired: true, message: chat.reply });
    }

    // The onboarding "communication check" invites very short replies
    // ("hi", "ok"), so relax the usual minimum for those turns only.
    // A linked PC is a typed chat window, so "hi" and "ok" are real turns there too.
    const onPc = accessContext.getStore()?.identity?.platform === "windows";
    const minLength = withImages ? 0 : ctx.onboarding || onPc ? 1 : 3;
    if (text?.length < minLength) {
      return res.status(400).json({
        success: false,
        message: "Text length short",
      });
    }

    // The 256-char cap suits the kids' product; adults in the Companion app
    // write real paragraphs.
    const isAdult =
      !!session.profile_id &&
      (await audienceForProfile(session.profile_id).catch(() => "child")) ===
        "adult";
    const maxLength = isAdult ? 6000 : onPc ? 2000 : 256;
    perfTrace.mark("msg.audience", { adult: isAdult });

    // Hands-free's follow-up window can hear the tail of her own voice and
    // send it back as the person's next turn — which she answers, and hears
    // again. Refuse anything that is her last reply played back to her. The
    // phone treats the refusal as a failed turn and keeps listening.
    // Conversation mode on the web leaves the mic open the same way.
    if (ctx.companion?.handsFree || ctx.companion?.conversation) {
      const recent = await messageService
        .getMessages(session.id, callerProfileId ?? null)
        .catch(() => []);
      const last = [...recent].reverse().find((m) => !m.is_human);
      const fresh =
        last && Date.now() - new Date(last.created_at).getTime() < ECHO_WINDOW_MS;
      perfTrace.mark("msg.echoCheck");
      if (fresh && isEcho(text, last.text)) {
        console.warn("[message] refused a hands-free echo of her own reply");
        return res.status(409).json({
          success: false,
          echo: true,
          message: "That sounded like Athena's own voice, so it was ignored.",
        });
      }
    }
    if (text?.length > maxLength) {
      return res.status(400).json({
        success: false,
        message: "Text length too long",
      });
    }

    // Images: an adult on their own session, like everything she can make or
    // do. Each one must be theirs, or on a message they can already see.
    if (withImages) {
      if (!isAdult || ctx.guardian || callerProfileId == null) {
        return res.status(403).json({ success: false, message: "Images in chat are for adult accounts." });
      }
      const rows = await chatImages.readable(
        [...imageIds, ...(imageEdit ? [imageEdit.image, imageEdit.mask] : [])],
        callerProfileId,
      );
      const usable = new Map(rows.filter((r) => r.uri && !r.deleted_at).map((r) => [r.uuid, r]));
      ctx.images = imageIds
        .map((u) => usable.get(u))
        .filter((r) => r && r.kind !== "mask")
        .map(chatImages.shape);
      if (ctx.images.length < imageIds.length) {
        return res.status(404).json({ success: false, message: "One of those images isn't available any more." });
      }
      ctx.imageMode = imageMode;
      if (imageEdit) {
        const target = usable.get(imageEdit.image);
        const mask = usable.get(imageEdit.mask);
        if (!text || !target || target.kind === "mask" || mask?.kind !== "mask") {
          return res.status(400).json({ success: false, message: "Choose an area of an image and say what to change." });
        }
        ctx.imageMode = { ...(imageMode || imageRequest.parseMode({})), edit: { image: target.uuid, mask: mask.uuid } };
        // The picture they painted on travels with the message.
        if (!ctx.images.some((i) => i.uuid === target.uuid)) ctx.images.unshift(chatImages.shape(target));
      }
    }

    // The fast guess at which sources this needs (Jev, ~0.2 s), started now
    // so it overlaps the bookkeeping below. The reply reuses it rather than
    // asking twice. Adults on their own session only — never a Guardian
    // session, whose account is the parent's and whose words are a child's.
    if (isAdult && !ctx.guardian && text) {
      ctx.guessPromise = perfTrace.timed(
        "jev.guess",
        toolIntent
          .guess(text, { profileId: session.profile_id, audience: "adult" })
          .catch(() => null),
      );
      // Anyone watching this conversation sees the line in place of the
      // plain "thinking…" — typed turns and hands-free alike.
      ctx.guessPromise.then((guessed) => {
        // One line per turn, so a missing filler can be traced: was there a
        // guess, what did it announce, and who was watching.
        console.info(
          "[message] guess:",
          guessed
            ? `announce=[${guessed.announce.join(",")}] filler=${guessed.filler?.key || "none"} ${guessed.latencyMs}ms`
            : "none",
          `sockets=${clients?.get(session.uuid)?.size || 0}`,
          `wantsFiller=${!!ctx.companion?.filler}`,
        );
        perfTrace.set({
          guess: guessed
            ? {
                ms: guessed.latencyMs ?? null,
                model: guessed.model || null,
                fetch: guessed.fetch,
                announce: guessed.announce,
                filler: guessed.filler?.key || null,
                window: guessed.window,
                scores: Object.fromEntries(
                  Object.entries(guessed.scores || {}).map(([k, v]) => [k, Math.round(v * 100) / 100]),
                ),
              }
            : null,
        });
        if (guessed?.filler) {
          broadcastToSession(clients, session.uuid, {
            rpc: "filler",
            filler: guessed.filler,
          });
          perfTrace.mark("msg.fillerSocket");
        }
      });
    }

    // Lake Norman mission state is server-owned. Apply any deterministic
    // message transition first, then replace client steering with the durable
    // phase and private backend briefing used for this same Athena response.
    if (
      ctx.guardianAuth?.adventure_key === missionService.LAKE_NORMAN_ADVENTURE
    ) {
      const adventureKey = ctx.guardianAuth.adventure_key;
      const guardianId = ctx.guardianAuth.guardian_id;
      try {
        if (missionService.getIndexDef(adventureKey)) {
          // Mission 3 "The First Watch". Reading a card code to Athena in chat
          // IS the report — the loop the kids actually love — and because the
          // index is network-shared it advances the mission for EVERY Guardian,
          // not just the one who typed it.
          const transition = await missionService.applyIndexMessageTransition(
            adventureKey,
            guardianId,
            text,
          );
          ctx.mission = await missionService.getIndexPromptContext(
            adventureKey,
            guardianId,
            transition,
          );
          // Shared state changed: fan out to every Guardian in the campaign so
          // all eight panels update, not just this Guardian's own devices.
          if (transition?.kind === "code_accepted") {
            await missionService.issueIndexClue(adventureKey, guardianId);
            broadcastToAdventure(adventureKey, { rpc: "indexUpdate" });
          }
        } else {
          const transition = await missionService.applyMessageTransition(
            adventureKey,
            guardianId,
            text,
          );
          ctx.mission = await missionService.getMissionPromptContext(
            adventureKey,
            transition,
          );
        }
      } catch (err) {
        console.warn("[message] mission state unavailable:", err.message);
      }
    }

    // Rescue Ratatouille trail state is likewise server-owned. A key typed or
    // spoken in chat counts as "reporting to Athena": it's accepted here (the
    // decryption still happens in the panel) and the transition + live
    // progress steer this same Athena response.
    if (
      ctx.guardianAuth?.adventure_key === missionService.RATATOUILLE_ADVENTURE
    ) {
      try {
        const transition = await missionService.applyTrailMessageTransition(
          ctx.guardianAuth.adventure_key,
          ctx.guardianAuth.guardian_id,
          text,
        );
        ctx.mission = await missionService.getTrailPromptContext(
          ctx.guardianAuth.adventure_key,
          ctx.guardianAuth.guardian_id,
          transition,
        );
        // A key accepted in chat changes shared trail state — nudge every
        // device on this credential to re-fetch the mission panel.
        if (transition === "key_accepted") {
          broadcastToGuardian(ctx.guardianAuth.guardian_id, {
            rpc: "trailUpdate",
          });
        }
      } catch (err) {
        console.warn("[message] trail state unavailable:", err.message);
      }
    }

    // Card games are adjudicated server-side BEFORE the prompt is built, so
    // the moves Athena narrates have actually happened and her hand is real
    // rather than improvised. Never blocks the conversation.
    try {
      ctx.game = await gameService.applyGameMessage(
        session.id,
        text || "",
        session.profile_id || null,
      );
    } catch (err) {
      console.warn("[message] game state unavailable:", err.message);
    }

    // Attributed to the caller, not to the session's owner. With two
    // guardians in one conversation those are different people, and a
    // transcript that cannot tell them apart makes Athena confidently put one
    // guardian's words in the other's mouth.
    perfTrace.mark("msg.preSave");
    const humanChatUuid = await messageService.addMessage(
      session.id,
      true,
      text || "",
      session.mode,
      callerProfileId ?? session.profile_id ?? null,
      ...(ctx.replyTo ? [null, { replyTo: ctx.replyTo, privateProfileId: ctx.replyPrivateProfileId }] : []),
    );

    if (ctx.images?.length) await chatImages.link(humanChatUuid, ctx.images.map((i) => i.uuid));

    await sessionService.updateSession(session.id, { is_busy: true });

    broadcastToSession(clients, session.uuid, {
      rpc: "sessionStatus",
      session: {
        is_busy: true,
      },
    });

    // A client that plays fillers gets one the moment the guess lands; the
    // reply is told it was said, so she doesn't say it again.
    perfTrace.mark("msg.saved", { messageUuid: humanChatUuid || null });
    let filler = null;
    if (ctx.companion?.filler && ctx.guessPromise) {
      // The acknowledgement waits for the guess here, so this is time the
      // person's message spends unanswered on the wire.
      const endWait = perfTrace.begin("msg.ackWaitsForGuess");
      filler = (await ctx.guessPromise)?.filler || null;
      endWait({ filler: filler?.key || null });
      if (filler) ctx.fillerSpoken = filler.text;
    }

    // Before the response goes out, so its "finish" never ends the trace
    // that the reply is about to carry on.
    perfTrace.set({ replying: true });
    res.json({
      ...(filler ? { filler } : {}),
      message: {
        uuid: humanChatUuid,
        text: text || "",
        is_human: true,
        created_at: Date.now(),
        ...(ctx.images?.length ? { images: ctx.images } : {}),
        ...(ctx.replyTo ? { reply_to_uuid: ctx.replyTo } : {}),
      },
      session: {
        sessionId: session.uuid,
        is_busy: true,
      },
    });

    perfTrace.mark("msg.ack", { fillerInAck: filler?.key || null });
    processAiResponse(session, text || "(They sent this without any words.)", clients, ctx);
  } catch (err) {
    perfTrace.set({ preReplyError: err?.code || err?.name || "error" });
    console.error("Error in addMessage (Pre-AI):", err);
    if (!res.headersSent) {
      res
        .status(500)
        .json({ success: false, message: "Failed to process message" });
    }
  }
}

module.exports = {
  getMessage,
  addMessage,
  waitForReply,
};
