/** The two actions the owner authorized on 2026-12-26. Weighted toward refusal. */
jest.mock("uuid", () => ({ v4: () => "id" }));
jest.mock("../../helpers/db", () => ({ query: jest.fn() }));
jest.mock("../securityStance/store", () => ({ current: jest.fn(), proof: jest.fn(async () => null), change: jest.fn(async () => true), closeCheckins: jest.fn(async () => undefined), familyIdOf: jest.fn(async () => null) }));
jest.mock("../systemHealth", () => ({ isOwner: jest.fn(async (id) => id === 1) }));
jest.mock("../headsUp", () => ({ enabled: jest.fn(async () => false), setEnabled: jest.fn(async () => undefined) }));
jest.mock("../audience", () => ({ audienceForProfile: jest.fn(async (id) => (id === 3 ? "child" : "adult")) }));

const store = require("../securityStance/store");
const headsUp = require("../headsUp");
const registry = require("./registry");
const stance = registry.get("set_security_stance");
const alerts = registry.get("set_heads_up_alerts");
const at = (s) => store.current.mockResolvedValue({ stance: s, version: 4 });
const oldEnv = { ...process.env };
beforeEach(() => { process.env.EUFY_AUTHORIZED_PROFILE_IDS = "1,2"; store.change.mockClear(); at("home"); });
afterAll(() => { process.env = oldEnv; });

test("neither may ever stand, both ask in typed chat's one-string shape", () => {
	for (const a of [stance, alerts]) expect(a).toMatchObject({ standing: false, jsonParams: true, consentType: "action_authority", sameAs: false });
	expect([stance, alerts].some((a) => a.direct || a.deviceInstant)).toBe(false);
});
test("the stance is offered only to household-security adults and takes only the four words", async () => {
	expect(stance.availableTo(1)).toBe(true);
	expect(stance.availableTo(7)).toBe(false);
	await expect(stance.normalize({ stance: "locked_up" }, { profileId: 7 })).rejects.toThrow(/authorized/);
	await expect(stance.normalize({ stance: "off" }, { profileId: 1 })).rejects.toThrow(/which stance/);
	await expect(stance.normalize({ stance: "home" }, { profileId: 1 })).rejects.toThrow(/already on Home/);
	await expect(stance.normalize({ stance: "locked up", until: "yesterday" }, { profileId: 1 })).rejects.toThrow(/time I can read/);
	expect(await stance.normalize({ stance: "Lock Down", why: "storm", extra: "x" }, { profileId: 2 })).toEqual({ stance: "lock_down", from: "home", why: "storm" });
});
test("the card names the automatic clips and that the internet stays on", () => {
	for (const to of ["elevated", "locked_up", "lock_down"]) {
		const text = stance.summarize({ from: "home", stance: to, until: "2026-12-28T17:00:00Z" });
		expect(text.length).toBeLessThanOrEqual(500);
		expect(text).toMatch(/This does not disconnect the internet\. Alerts still depend on it\.$/);
		if (to !== "elevated") expect(text).toMatch(/Record a short clip by itself/);
	}
});
test("who may lower it is checked again when it runs", async () => {
	at("locked_up");
	await expect(stance.normalize({ stance: "home" }, { profileId: 2 })).rejects.toThrow(/Only the owner/);
	await expect(stance.execute(2, { from: "locked_up", stance: "home" })).rejects.toThrow(/Only the owner/);
	at("lock_down");
	await expect(stance.execute(1, { from: "lock_down", stance: "home" })).rejects.toThrow(/fresh sign-in/);
	expect(store.change).not.toHaveBeenCalled();
	at("locked_up");
	expect(await stance.execute(1, { from: "locked_up", stance: "home" }, { actionUuid: "u" })).toMatchObject({ ref: "security_stance:5" });
	expect(store.change).toHaveBeenCalledWith(expect.objectContaining({ actionUuid: "u", profileId: 1, to: "home" }));
});
test("heads-up alerts: on or off for the approving adult, nothing else", async () => {
	expect(await alerts.availableTo(3)).toBe(false);
	expect(await alerts.normalize({ heads_up: "ON", profile: 9 }, { profileId: 1 })).toEqual({ heads_up: "on" });
	await expect(alerts.normalize({ heads_up: "off" }, { profileId: 1 })).rejects.toThrow(/already off/);
	await expect(alerts.normalize({ heads_up: "maybe" }, { profileId: 1 })).rejects.toThrow(/on" or "off/);
	await alerts.execute(1, { heads_up: "on" }, { actionUuid: "u" });
	expect(headsUp.setEnabled).toHaveBeenCalledWith(1, true, "u");
});
