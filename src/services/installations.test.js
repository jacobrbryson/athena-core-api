jest.mock('../helpers/db', () => ({ query: jest.fn() }));
jest.mock('./systemHealth', () => ({ isOwner: jest.fn() }));
jest.mock('./androidRelease', () => ({ latest: jest.fn() }));
jest.mock('./windowsRelease', () => ({ latest: jest.fn() }));
jest.mock('../security/access', () => ({ allowed: jest.fn() }));
jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));
jest.mock('./outage/store', () => ({ bridgeHealth: jest.fn() }));

const pool = require('../helpers/db');
const { isOwner } = require('./systemHealth');
const androidRelease = require('./androidRelease');
const { bridgeHealth } = require('./outage/store');
const { list } = require('./installations');

const NOW = new Date('2026-12-27T15:00:00Z');
const ago = (hours) => new Date(NOW - hours * 3_600_000);
const phone = (over = {}) => ({
  uuid: 'd1', profile_id: 7, name: 'Phone', platform: 'android', push_provider: 'fcm-actions', push_failures: 0,
  last_seen_at: ago(1), person: 'Sam', capabilities: { app: { versionCode: 20, versionName: '2.0', notificationsOn: true } }, ...over,
});
const run = async (rows) => { pool.query.mockResolvedValue([rows]); return list(7, { now: NOW, env: {} }); };

beforeEach(() => {
  jest.clearAllMocks();
  isOwner.mockResolvedValue(false);
  androidRelease.latest.mockResolvedValue({ versionCode: 20, versionName: '2.0', builtAt: null });
  require('./windowsRelease').latest.mockResolvedValue({ versionCode: 5, versionName: '1.5' });
  bridgeHealth.mockResolvedValue({ state: 'ready', lastOkAt: ago(1) });
});

test("someone who is not the owner asks only for their own installs and their children's PCs, and never sees the home bridge", async () => {
  const out = await run([phone()]);
  const [sql, params] = pool.query.mock.calls[0];
  expect(sql).not.toContain('other.family_id');
  expect(sql.match(/me\.role IN \('owner', 'parent', 'guardian'\)/g)).toHaveLength(2);
  expect(params).toEqual([7, ['android', 'car', 'windows'], 7, 7]);
  expect(bridgeHealth).not.toHaveBeenCalled();
  expect(out.installs.map((i) => i.kind)).toEqual(['phone', 'server']);
});

test('the owner sees the family, but not what time anyone else was last on their phone', async () => {
  isOwner.mockResolvedValue(true);
  const out = await run([phone(), phone({ uuid: 'd2', profile_id: 8, last_seen_at: ago(30) })]);
  expect(pool.query.mock.calls[0][0]).toContain('other.family_id = me.family_id');
  expect(out.installs[0]).toMatchObject({ mine: true, person: null, lastCheckInAt: ago(1).toISOString() });
  expect(out.installs[1]).toMatchObject({ mine: false, person: 'Sam', lastCheckInAt: null, lastCheckInDays: 1 });
  expect(JSON.stringify(out.installs[1])).not.toContain(ago(30).toISOString());
});

test('compares the reported version with the published one, and admits when none was reported', async () => {
  const out = await run([
    phone(), phone({ capabilities: JSON.stringify({ app: { versionCode: 19, versionName: '1.9' } }) }), phone({ capabilities: null }),
  ]);
  expect(out.installs.slice(0, 3).map((i) => [i.version, i.versionStatus])).toEqual([['2.0', 'current'], ['1.9', 'behind'], [null, 'unknown']]);
});

test('health: quiet outranks old problems, then failures, then notifications off', async () => {
  const out = await run([
    phone(), phone({ last_seen_at: ago(24 * 9), push_failures: 3 }), phone({ last_seen_at: null }), phone({ push_failures: 1 }),
    phone({ capabilities: { app: { notificationsOn: false } }, push_provider: null }), phone({ push_provider: null }),
  ]);
  expect(out.installs.slice(0, 6).map((i) => i.health.status)).toEqual(['ok', 'quiet', 'quiet', 'attention', 'attention', 'attention']);
  expect(out.installs[1].health.detail).toBe('Not heard from in 9 days');
  expect(out.installs[4].health.detail).toMatch(/turned off/);
});

test('a source that cannot be read is named and the rest still shows', async () => {
  isOwner.mockResolvedValue(true);
  androidRelease.latest.mockRejectedValue(new Error('no access'));
  bridgeHealth.mockRejectedValue(new Error('no table'));
  const out = await run([phone()]);
  expect(out.unavailable).toEqual(['latest Android version', 'home camera bridge']);
  expect(out.installs[0].versionStatus).toBe('unknown');
});

test('the home bridge reads down, stale or well from the outage watch', async () => {
  isOwner.mockResolvedValue(true);
  const statusOf = async (b) => { bridgeHealth.mockResolvedValue(b); return (await run([])).installs.find((i) => i.kind === 'home')?.health.status; };
  expect(await statusOf({ state: 'ready', lastOkAt: ago(1) })).toBe('ok');
  expect(await statusOf({ state: 'ready', lastOkAt: ago(48) })).toBe('quiet');
  expect(await statusOf({ state: 'unreachable', lastOkAt: ago(2) })).toBe('attention');
  expect(await statusOf({ state: 'unknown', lastOkAt: null })).toBeUndefined();
});

test("a parent can unlink their child's PC, and it is judged against the Windows release", async () => {
  const pc = phone({ uuid: 'pc', profile_id: 9, platform: 'windows', push_provider: null, childs_pc: 1, person: 'Robin', capabilities: { app: { versionCode: 4, versionName: '1.4' } } });
  const [child, phoneRow] = (await run([pc, phone()])).installs;
  expect(child).toMatchObject({ kind: 'pc', person: 'Robin', canUnlink: true, versionStatus: 'behind', health: { status: 'ok' }, lastCheckInAt: null });
  expect(phoneRow).toMatchObject({ canUnlink: false, versionStatus: 'current' });
  expect((await run([{ ...pc, childs_pc: 0 }])).installs[0].canUnlink).toBe(false);
});
