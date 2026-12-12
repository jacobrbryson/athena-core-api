jest.mock('../helpers/db', () => ({ query: jest.fn() }));
const db = require('../helpers/db');
const symptomLog = require('./symptomLog');

beforeEach(() => db.query.mockReset());
const stored = (over = {}) => ({ id: 7, uuid: 'mine', kind: 'sinus', label: null, severity: 2, started_on: '2026-12-01', started_time: '08:30:00', ended_on: null, ended_time: null, notes: null, source: 'manual', ...over });

test('one logged without an end is over the same day; ongoing stays open', async () => {
  db.query.mockResolvedValue([{}]);
  const headache = await symptomLog.add(42, { kind: 'headache', severity: 3, started_on: '2026-12-10', started_time: '14:30' });
  expect(headache).toMatchObject({ name: 'Headache', severity: 3, started_on: '2026-12-10', ended_on: '2026-12-10', ongoing: false });
  expect(db.query.mock.calls[0][1][1]).toBe(42);
  await expect(symptomLog.add(42, { kind: 'sinus', started_on: '2026-12-10', ongoing: true })).resolves.toMatchObject({ ended_on: null, ongoing: true });
  await expect(symptomLog.add(42, { kind: 'other', label: 'Ringing ears', today: '2026-12-11' })).resolves.toMatchObject({ name: 'Ringing ears', started_on: '2026-12-11' });
});

test('nonsense is refused before anything is written', async () => {
  const base = { kind: 'headache', started_on: '2026-12-10' };
  for (const bad of [{ kind: 'toString' }, { kind: 'other' }, { severity: 6 }, { severity: 2.5 }, { started_on: '2026-02-31' }, { started_on: '2999-01-01' }, { started_time: '25:00' }, { ended_on: '2026-12-09' }, { started_time: '14:00', ended_on: '2026-12-10', ended_time: '13:00' }]) {
    await expect(symptomLog.add(42, { ...base, ...bad })).rejects.toMatchObject({ status: 400 });
  }
  expect(db.query).not.toHaveBeenCalled();
});

test('ending one changes only that, for its owner only', async () => {
  db.query.mockResolvedValueOnce([[]]);
  await expect(symptomLog.update(42, 'someone-elses', { ended_on: '2026-12-05' })).resolves.toBeNull();
  expect(db.query.mock.calls[0][1]).toEqual(['someone-elses', 42]);
  db.query.mockResolvedValueOnce([[stored()]]).mockResolvedValueOnce([{}]);
  await expect(symptomLog.update(42, 'mine', { ended_on: '2026-12-05' })).resolves.toMatchObject({ kind: 'sinus', severity: 2, started_time: '08:30', ended_on: '2026-12-05', ongoing: false });
  expect(db.query.mock.calls[2][1]).toEqual(['sinus', null, 2, '2026-12-01', '08:30', '2026-12-05', null, null, 7, 42]);
  db.query.mockResolvedValueOnce([[stored({ ended_on: new Date('2026-12-05T00:00:00Z') })]]).mockResolvedValueOnce([{}]);
  await expect(symptomLog.update(42, 'mine', { ongoing: true })).resolves.toMatchObject({ ongoing: true });
});

test('the list reaches back for what began earlier and is still going', async () => {
  db.query.mockResolvedValueOnce([[stored()]]);
  const r = await symptomLog.list(42, { today: '2026-12-12', days: 7 });
  expect(db.query.mock.calls[0][1]).toEqual([42, '2026-12-12', '2026-12-06']);
  expect(db.query.mock.calls[0][0]).toContain('ended_on IS NULL OR ended_on >=');
  expect(r.entries[0]).toMatchObject({ name: 'Sinus pressure', ongoing: true });
  expect(r.kinds).toContainEqual({ kind: 'constipation', name: 'Constipation' });
});

test('removing is the owner\'s own', async () => {
  db.query.mockResolvedValueOnce([{ affectedRows: 0 }]);
  await expect(symptomLog.remove(42, 'x')).resolves.toBe(false);
  expect(db.query.mock.calls[0][1]).toEqual(['x', 42]);
});
