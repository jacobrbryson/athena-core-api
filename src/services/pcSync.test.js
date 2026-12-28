jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));
jest.mock('../helpers/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('./memoryStore/extract', () => ({ extractMessages: jest.fn() }));
jest.mock('./memoryStore/events', () => ({ deleteEvent: jest.fn() }));
jest.mock('./pcSync', () => { const real = jest.requireActual('./pcSync'); return { ...real, sync: jest.fn(async () => ({ ok: true })) }; });
const { pairTurns, noteKey, factText, clockFor, sync } = require('./pcSync');

// The queries themselves run against a real, throwaway database in the workspace's
// kids-pc/test-sync-database.cjs.
const row = (uuid, human, who, text, seconds, more = {}) => ({ session_id: 1, uuid, is_human: human, profile_id: who, voice_id: null, text, created_at: new Date(Date.UTC(2026, 11, 27, 9, 0, seconds)), ...more });

test("another adult's words, and what she told them, are never sent to this person's PC", () => {
  const turns = pairTurns([row('a', 1, 7, 'mine', 0), row('b', 0, null, 'to me', 2), row('c', 1, 8, 'theirs', 4), row('d', 0, null, 'to them', 6), row('e', 1, null, 'a guest', 8, { voice_id: 3 }), row('f', 0, null, 'to the guest', 9)], 7);
  expect(turns.map((t) => [t.id, t.user, t.athena])).toEqual([['a', 'mine', 'to me']]);
});

test('two conversations at once keep their own answers, and a late nudge joins none', () => {
  const turns = pairTurns([row('a', 1, 7, 'one', 0), row('b', 1, 7, 'two', 1, { session_id: 2 }), row('c', 0, null, 'to one', 2), row('d', 0, null, 'to two', 3, { session_id: 2 }), row('e', 0, null, 'nudge', 1200)], 7);
  expect(turns.map((t) => t.athena)).toEqual(['to one', 'to two']);
});

test('a note has one place however long it is, and shows as it was written', () => {
  const long = 'x'.repeat(300);
  expect(noteKey(long)).toHaveLength(noteKey(long).length);
  expect(noteKey(long).length).toBeLessThanOrEqual(120);
  expect(noteKey(`${long}a`)).not.toBe(noteKey(`${long}b`));
  expect(factText({ memory_key: noteKey(long), memory_value: long })).toBe(long);
  expect(factText({ memory_key: 'dog', memory_value: 'Biscuit' })).toBe('dog: Biscuit');
});

test("a PC's wrong clock is corrected and nothing can be from the future", () => {
  const now = new Date('2026-12-27T12:00:00Z');
  expect(clockFor({ now: '1970-01-01T00:10:00Z' }, now).read('1970-01-01T00:05:00Z')).toEqual(new Date('2026-12-27T11:55:00Z'));
  expect(clockFor({ now: now.toISOString() }, now).read('2027-01-01T00:00:00Z')).toEqual(now);
  expect(clockFor({}, now).read('nonsense')).toBeNull();
});

test('only a linked PC may sync, and only as the person its token belongs to', async () => {
  const { syncPc } = require('../controllers/companion');
  const run = async (user) => { const res = { status: jest.fn(() => res), json: jest.fn(() => res) }; await syncPc({ user, body: { profileId: 8, deviceId: 5 } }, res); return res; };
  for (const user of [undefined, { kind: 'device', platform: 'android', profileId: 7 }, { googleId: 'g' }, { kind: 'child', profileUuid: 'x' }]) expect((await run(user)).status).toHaveBeenCalledWith(403);
  expect(sync).not.toHaveBeenCalled();
  await run({ kind: 'device', platform: 'windows', profileId: 7, deviceId: 1 });
  expect(sync.mock.calls[0][0]).toEqual({ profileId: 7, deviceId: 1 });
});
