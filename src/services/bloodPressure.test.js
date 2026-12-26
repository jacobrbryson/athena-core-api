jest.mock('../helpers/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
const db = require('../helpers/db');
const bp = require('./bloodPressure');

beforeEach(() => { db.query.mockReset(); db.getConnection.mockReset(); });
const row = (sitting, on, systolic, diastolic, over = {}) => ({ sitting_uuid: sitting, taken_on: on, taken_time: '08:00:00', systolic, diastolic, pulse: null, arm: null, notes: null, source: 'manual', ...over });
const sit = (on, ...readings) => ({ taken_on: on, readings: readings.map(([systolic, diastolic]) => ({ systolic, diastolic, pulse: null })) });

test('readings taken together are one sitting, averaged', async () => {
  db.query.mockResolvedValue([{}]);
  const { sitting, warning } = await bp.add(42, { taken_on: '2026-12-10', taken_time: '07:30', readings: [{ systolic: 124, diastolic: 80, pulse: 60 }, { systolic: '118', diastolic: '76' }] });
  expect(sitting).toMatchObject({ systolic: 121, diastolic: 78, pulse: 60, source: 'manual' });
  expect(warning).toBeNull();
  const rows = db.query.mock.calls[0][1][0];
  expect(rows).toHaveLength(2);
  expect(rows.every((r) => r[1] === 42 && r[2] === sitting.uuid)).toBe(true);
});

test('nonsense is refused before anything is written', async () => {
  const ok = { taken_on: '2026-12-10', readings: [{ systolic: 120, diastolic: 80 }] };
  for (const bad of [{ readings: [] }, { readings: [{ systolic: 80, diastolic: 120 }] }, { readings: [{ systolic: 12, diastolic: 8 }] }, { readings: [{ systolic: 120.5, diastolic: 80 }] }, { readings: [{ systolic: 120, diastolic: null }] },
    { readings: [{ systolic: 120, diastolic: 80, pulse: 600 }] }, { taken_on: '2999-01-01' }, { taken_on: '2026-02-31' }, { taken_time: '25:00' }, { arm: 'leg' }, { readings: Array(6).fill({ systolic: 120, diastolic: 80 }) }]) {
    await expect(bp.add(42, { ...ok, ...bad })).rejects.toMatchObject({ status: 400 });
  }
  expect(db.query).not.toHaveBeenCalled();
});

test('the fixed warning comes at 180 or 120, from any one reading', () => {
  const w = (systolic, diastolic) => bp.warningFor([{ systolic: 120, diastolic: 80 }, { systolic, diastolic }]);
  expect(w(179, 119)).toBeNull();
  expect(w(180, 90)).toBe(bp.VERY_HIGH);
  expect(w(150, 120)).toContain('Call 911');
});

test('every edge of the categories', () => {
  const cases = [[119, 79, 'normal'], [120, 79, 'elevated'], [129, 79, 'elevated'], [129, 80, 'stage1'], [130, 79, 'stage1'], [139, 89, 'stage1'], [140, 89, 'stage2'], [118, 90, 'stage2']];
  for (const [s, d, want] of cases) expect([s, d, bp.categoryOf(s, d)]).toEqual([s, d, want]);
});

test('an average needs three different days, and a sitting counts once however many readings it has', () => {
  const two = [sit('2026-12-10', [150, 95]), sit('2026-12-10', [150, 95]), sit('2026-12-09', [150, 95])];
  expect(bp.weekEnding(two, '2026-12-10')).toMatchObject({ days: 2, sittings: 3, systolic: null, category: null });
  const three = [sit('2026-12-10', [140, 90], [140, 90], [140, 90]), sit('2026-12-09', [120, 75]), sit('2026-12-04', [118, 75]), sit('2026-12-03', [200, 110])];
  // The 3rd is the eighth day back. (140 + 120 + 118) / 3 = 126, (90 + 75 + 75) / 3 = 80.
  expect(bp.weekEnding(three, '2026-12-10')).toMatchObject({ days: 3, systolic: 126, diastolic: 80, category: 'stage1' });
});

test('the list is the caller\'s own, newest first, each with the average as it stood', async () => {
  db.query.mockResolvedValueOnce([[row('c', '2026-12-10', 130, 80), row('b', '2026-12-09', 120, 70), row('b', '2026-12-09', 124, 74), row('a', '2026-12-08', 118, 72)]]);
  const r = await bp.list(42, { today: '2026-12-11', days: 30 });
  expect(db.query.mock.calls[0][1]).toEqual([42, '2026-11-12', '2026-12-11']);
  expect(r.sittings.map((s) => [s.uuid, s.systolic, s.average?.systolic ?? null])).toEqual([['c', 130, 123], ['b', 122, null], ['a', 118, null]]);
  expect(r.week).toMatchObject({ days: 3, systolic: 123 });
});

test('an edit reaches only their own, keeps what was not sent, and rolls back whole', async () => {
  db.query.mockResolvedValueOnce([[]]);
  await expect(bp.update(42, 'x', { notes: 'a' })).resolves.toBeNull();
  expect(db.query.mock.calls[0][1]).toEqual(['x', 42]);
  const conn = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), query: jest.fn().mockResolvedValue([{}]) };
  db.getConnection.mockResolvedValue(conn);
  db.query.mockResolvedValue([[row('s', '2026-12-10', 124, 72, { notes: 'clinic' })]]);
  const { sitting } = await bp.update(42, 's', { readings: [{ systolic: 122, diastolic: 72 }] });
  expect(sitting).toMatchObject({ uuid: 's', systolic: 122, taken_time: '08:00', notes: 'clinic' });
  expect(conn.commit).toHaveBeenCalled();
  conn.query.mockRejectedValueOnce(new Error('gone'));
  await expect(bp.update(42, 's', { notes: 'b' })).rejects.toThrow('gone');
  expect(conn.rollback).toHaveBeenCalled();
});

test('the prompt gets the average and no category for a lone reading; a child gets nothing', async () => {
  db.query.mockResolvedValue([[row('a', '2026-12-10', 184, 100)]]);
  expect(await bp.buildContext(42, { audience: 'child', force: true })).toBeNull();
  const said = await bp.buildContext(42, { audience: 'adult', force: true, today: '2026-12-10' });
  expect(said).toContain('No 7-day average yet');
  expect(said).not.toContain('stage 2 range');
  expect(said).toContain(bp.VERY_HIGH);
  expect(bp.matches('it was 118 over 76')).toBe(true);
  expect(bp.matches('what is for dinner')).toBe(false);
});
