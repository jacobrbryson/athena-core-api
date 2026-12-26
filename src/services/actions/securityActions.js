/**
 * set_security_stance and set_heads_up_alerts — owner-authorized 2026-12-26
 * ("Build both … with the two new approval actions; night alerts still wait
 * for morning"). Exactly these two.
 *
 * How they stay narrow:
 *  - `standing: false`: every change asks, raising included.
 *  - set_security_stance accepts one of four words, a reason and an end time.
 *    Who may lower the house is decided in services/securityStance (owner
 *    only from Locked Up; owner with a fresh sign-in from LOCK DOWN), when
 *    proposed and again when it runs. It touches no lock, light, router or
 *    camera setting; its card names the automatic clips it turns on.
 *  - set_heads_up_alerts turns the person's own alerts on or off, nothing else.
 */
const stances = () => require("../securityStance");
const headsUp = () => require("../headsUp");
const invalid = (message) => Object.assign(new Error(message), { status: 400, code: "invalid_action_params" });
const base = { provider: null, consentType: "action_authority", reversible: true, standing: false, jsonParams: true };

const WORDS = { home: "home", normal: "home", elevated: "elevated", "locked up": "locked_up", locked_up: "locked_up", lock_down: "lock_down", "lock down": "lock_down", lockdown: "lock_down" };

module.exports = [
	{
		...base,
		id: "set_security_stance",
		label: "Change the house's security stance",
		availableTo: (profileId) => stances().authorized(profileId),
		describe:
			"Change how watchful the house is: home (normal), elevated (away, others home: tells them about unknown people and vehicles), " +
			"locked_up (everyone away: tells them about every person, vehicle, motion and thermostat change, and records short clips of unknown people), " +
			"or lock_down (an emergency: the same, clips of every person, and asks the household to check in). " +
			'Propose it when they ask ("lock the house up", "we\'re leaving for the weekend", "back to normal"). ' +
			"For leaving, ask whether everyone is out if you don't know. It doesn't cut the internet or lock any door: never say it does.",
		alternatives: "They can see and change it on Property → Security. Lowering it from LOCK DOWN is done there, after signing in again.",
		params: {
			stance: "home, elevated, locked_up or lock_down. Required.",
			until: "Optional. When they said they'd be back, as an ISO date-time with offset. You'll ask them then; it never lowers itself.",
			why: "Optional. Their reason in a few words.",
		},
		async normalize(raw = {}, ctx = {}) {
			const to = WORDS[String(raw.stance || "").trim().toLowerCase()];
			if (!to) throw invalid("Say which stance: Home, Elevated, Locked Up or LOCK DOWN");
			const cur = await stances().vouch(ctx.profileId, to);
			const end = to === "home" ? null : stances().cleanEnd(raw.until);
			if (cur.stance === to && !end) throw invalid(`The house is already on ${stances().NAMES[to]}`);
			const why = typeof raw.why === "string" ? raw.why.replace(/\s+/g, " ").trim().slice(0, 200) : "";
			return { stance: to, from: cur.stance, ...(end ? { until: end.toISOString() } : {}), ...(why ? { why } : {}) };
		},
		summarize(p) {
			const { NAMES, EFFECTS, NOT_OFFLINE, dayClock } = stances();
			const head = `Switch the house from ${NAMES[p.from]} to ${NAMES[p.stance]}${p.until ? ` until ${dayClock(p.until)} (I'll ask then, it won't lower itself)` : ""}. `;
			// Long lists must not push the honest limit off the card.
			const tail = p.stance === "home" ? "" : ` ${NOT_OFFLINE}`;
			return `${head}${EFFECTS[p.stance].join("; ")}.`.slice(0, 500 - tail.length) + tail;
		},
		// Going out twice in one day is normal, and the stance itself says whether a change is needed.
		sameAs: false,
		async execute(profileId, p, ctx = {}) {
			const out = await stances().change({ profileId, from: p.from, to: p.stance, reason: p.why || null, plannedEnd: p.until || null, actionUuid: ctx.actionUuid || null });
			return { ref: `security_stance:${out.version}`, detail: out };
		},
	},
	{
		...base,
		id: "set_heads_up_alerts",
		label: "Turn heads-up alerts on or off",
		availableTo: async (profileId) => (await require("../audience").audienceForProfile(profileId)) === "adult",
		describe:
			"Turn the person's own heads-up alerts on or off: one message when separate warnings add up (weather, the house, nearby 911 calls, official notices, low gas, cameras). " +
			'Propose it when they ask ("turn on heads-up alerts", "warn me when things start stacking up") or say yes to your offer. It changes no other alert.',
		alternatives: "The switch is also on Property → Security, and on Home when there's something to offer.",
		params: { heads_up: "on or off. Required." },
		async normalize(raw = {}, ctx = {}) {
			const v = raw.heads_up === true ? "on" : raw.heads_up === false ? "off" : String(raw.heads_up || "").trim().toLowerCase();
			if (v !== "on" && v !== "off") throw invalid('Say "on" or "off" for heads-up alerts');
			if ((await headsUp().enabled(ctx.profileId)) === (v === "on")) throw invalid(`Heads-up alerts are already ${v}`);
			return { heads_up: v };
		},
		summarize: (p) =>
			p.heads_up === "on"
				? "Turn on heads-up alerts: one message when separate warnings add up, updates when it changes, and one all-clear. Your other alerts stay as they are."
				: "Turn off heads-up alerts. Your other alerts stay as they are.",
		sameAs: false,
		async execute(profileId, p, ctx = {}) {
			await headsUp().setEnabled(profileId, p.heads_up === "on", ctx.actionUuid || null);
			return { ref: `heads_up:${p.heads_up}` };
		},
	},
];
