const { createHeldNudge } = require("./heldNudge");

const END = new Date("2026-12-27T11:00:00Z");
function build({ quiet, enabled = false, rows = [] }) {
	const pool = { query: jest.fn(async (sql) => (/^SELECT/.test(sql) ? [rows] : [{ affectedRows: 1 }])) };
	const push = { deliverNudge: jest.fn(async () => ({ sent: 1 })) };
	const initiative = { getPref: async () => ({ enabled }), inQuietHours: () => quiet, quietEndsAt: () => END };
	return { pool, push, held: createHeldNudge({ pool: () => pool, push: () => push, initiative: () => initiative }) };
}
const note = { triggerId: "security_stance", dedupeKey: "k", text: "Motion", url: "/properties/security", facts: { kind: "motion" } };

test("in quiet hours it is written at once, marked held, kept until after the window, and not pushed", async () => {
	const b = build({ quiet: true });
	expect(await b.held.tell(1, { ...note, urgent: true })).toMatchObject({ written: true, pushed: false, held: true });
	expect(b.push.deliverNudge).not.toHaveBeenCalled();
	const params = b.pool.query.mock.calls[0][1];
	expect(params).toContain(END);
	expect(JSON.parse(params[6])).toMatchObject({ held: true, kind: "motion" });
});
test("throughQuiet is pushed at once in quiet hours, and stays held for the morning if no phone got it", async () => {
	const b = build({ quiet: true });
	expect(await b.held.tell(1, { ...note, throughQuiet: true })).toMatchObject({ pushed: true, held: false });
	expect(b.push.deliverNudge).toHaveBeenCalledTimes(1);
	b.push.deliverNudge.mockResolvedValue({ sent: 0 });
	expect(await b.held.tell(1, { ...note, throughQuiet: true })).toMatchObject({ written: true, pushed: false, held: true });
	expect(JSON.parse(b.pool.query.mock.calls[1][1][6])).toMatchObject({ held: true });
});
test("outside them it is pushed now, and a repeat isn't pushed again", async () => {
	const b = build({ quiet: false });
	expect(await b.held.tell(1, note)).toMatchObject({ pushed: true, held: false });
	b.pool.query.mockResolvedValue([{ affectedRows: 0 }]);
	expect(await b.held.tell(1, note)).toMatchObject({ written: false });
	expect(b.push.deliverNudge).toHaveBeenCalledTimes(1);
});
test("every held one goes out in the morning for people Initiative doesn't cover, and none before", async () => {
	const rows = [1, 2, 3].map((n) => ({ uuid: `u${n}`, profile_id: 1, trigger_id: "security_stance", text: `m${n}`, facts: '{"held":true,"url":"/properties/security"}' }));
	const morning = build({ quiet: false, rows });
	expect(await morning.held.releaseHeld(["security_stance"])).toEqual({ released: 3 });
	expect(morning.push.deliverNudge).toHaveBeenCalledWith(1, expect.objectContaining({ uuid: "u1", url: "/properties/security" }));
	expect(await build({ quiet: true, rows }).held.releaseHeld(["security_stance"])).toEqual({ released: 0 });
	expect(await build({ quiet: false, enabled: true, rows }).held.releaseHeld(["security_stance"])).toEqual({ released: 0 });
});
