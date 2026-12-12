jest.mock('../../helpers/db', () => ({ query: jest.fn() }));
jest.mock('../credentials', () => ({ list: jest.fn() }));
jest.mock('../consent', () => ({ hasConsentForProfile: jest.fn() }));
jest.mock('../connectors/whoop', () => ({ sleepHistory: jest.fn() }));
jest.mock('../connectors/fitbit', () => ({ nightHistory: jest.fn() }));
jest.mock('../connectors/vesync', () => ({ listWeighIns: jest.fn() }));
jest.mock('../foodLog', () => ({ zoneOf: jest.fn(async () => 'America/New_York') }));
const pool = require('../../helpers/db');
const credentials = require('../credentials');
const { hasConsentForProfile } = require('../consent');
const whoop = require('../connectors/whoop');
const fitbit = require('../connectors/fitbit');
const vesync = require('../connectors/vesync');
const fuel = require('./fuel');

const day = (n) => new Date(Date.parse('2026-10-01T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const days = (n, f = () => ({})) => Array.from({ length: n }, (_, i) => ({ day: day(i), kcal: 2200, complete: true, late: false, ...f(i) }));
const weights = (n, kgPerDay) => Array.from({ length: n }, (_, i) => ({ day: day(i), kg: 90 + kgPerDay * i }));

beforeEach(() => { jest.clearAllMocks(); fuel._reset(); });

test('maintenance is intake less what the scale moved', () => {
  expect(fuel.maintenance(days(30), weights(30, 0))).toMatchObject({ kcal: 2200, lbPerWeek: 0 });
  // Losing 0.05 kg a day is about 385 kcal a day of deficit.
  expect(fuel.maintenance(days(30), weights(30, -0.05))).toMatchObject({ kcal: 2600, lbPerWeek: -0.8 });
});

test('a thin scale, a short span or a gappy log says nothing', () => {
  expect(fuel.maintenance(days(30), weights(7, 0))).toBeNull();
  expect(fuel.maintenance(days(30), weights(10, 0))).toBeNull();
  expect(fuel.maintenance(days(30, (i) => ({ complete: i % 2 === 0 })), weights(30, 0))).toBeNull();
  expect(fuel.maintenance(days(30, () => ({ kcal: 9000 })), weights(30, 0))).toBeNull();
});

test('three solid recent weeks count even after a gap', () => {
  const list = days(50, (i) => ({ complete: i >= 25 }));
  expect(fuel.maintenance(list, weights(50, 0))).toMatchObject({ kcal: 2200, days: 24, coverage: 86 });
});

test('a half-logged day is not a light day, and a back-filled entry has no time', () => {
  const e = (d, calories, created_at) => ({ day: d, calories, created_at });
  const [a, b] = fuel.daysOf([
    e('2026-11-01', 400, '2026-11-01T13:00:00Z'), e('2026-11-01', 400, '2026-11-01T18:00:00Z'),
    e('2026-11-02', 700, '2026-11-05T13:00:00Z'), e('2026-11-02', 700, '2026-11-05T13:01:00Z'), e('2026-11-02', 700, '2026-11-05T13:02:00Z'),
  ], 'America/New_York');
  expect(a).toMatchObject({ complete: false, late: false });
  expect(b).toMatchObject({ complete: true, late: null });
  // 9:30 PM in New York is the next day in UTC.
  expect(fuel.daysOf([e('2026-11-03', 500, '2026-11-04T02:30:00Z')], 'America/New_York')[0].late).toBe(true);
});

test('light and late days compare with the night that followed them', () => {
  const list = days(30, (i) => ({ kcal: i % 3 === 0 ? 1500 : 2400, late: i % 2 === 0 }));
  const scoreByDay = new Map(list.map((d, i) => [day(i + 1), i % 3 === 0 ? 50 : 70]));
  const r = fuel.summarize({ days: list, weights: [], scoreByDay });
  expect(r).toMatchObject({ status: 'ready', light: { avg: 50, othersAvg: 70, gap: -20 }, maintenance: null });
  expect(fuel.sentence(r)).toMatch(/lightest days.*20 points lower/);
  expect(fuel.sentence(r)).toMatch(/pattern rather than proof/);
});

test('a small gap is called about the same', () => {
  const list = days(30, (i) => ({ late: i % 2 === 0 }));
  const scoreByDay = new Map(list.map((d, i) => [day(i + 1), i % 2 ? 61 : 60]));
  const r = fuel.summarize({ days: list, weights: [], scoreByDay });
  expect(r.light).toBeNull(); // every day the same calories
  expect(fuel.sentence(r)).toMatch(/about the same/);
});

test('gathering and inconclusive are said plainly', () => {
  expect(fuel.summarize({ days: days(5), weights: [], scoreByDay: new Map() })).toMatchObject({ status: 'gathering', have: 5 });
  expect(fuel.summarize({ days: days(20), weights: [], scoreByDay: new Map() })).toMatchObject({ status: 'flat' });
});

test('without health consent neither WHOOP nor the scale is read', async () => {
  credentials.list.mockResolvedValue([{ provider: 'whoop', status: 'active' }, { provider: 'vesync', status: 'active' }]);
  hasConsentForProfile.mockResolvedValue(false);
  expect(await fuel.analyze(1)).toEqual({ status: 'not_linked' });
  expect(whoop.sleepHistory).not.toHaveBeenCalled();
  expect(vesync.listWeighIns).not.toHaveBeenCalled();
});

test('reads only their own finished days, and one provider down leaves the other', async () => {
  credentials.list.mockResolvedValue([{ provider: 'whoop', status: 'active' }, { provider: 'vesync', status: 'active' }]);
  hasConsentForProfile.mockResolvedValue(true);
  whoop.sleepHistory.mockRejectedValue(new Error('down'));
  vesync.listWeighIns.mockResolvedValue(Array.from({ length: 30 }, (_, i) => ({ at: `${day(i)}T12:00:00Z`, weight_kg: 90 })));
  pool.query.mockResolvedValue([Array.from({ length: 30 }, (_, i) => [0, 1, 2].map((k) => ({ day: day(i), calories: 700, created_at: `${day(i)}T1${k}:00:00Z` }))).flat()]);
  const r = await fuel.analyze(7, { now: new Date('2026-11-05T15:00:00Z') });
  expect(pool.query.mock.calls[0][1]).toEqual([7, expect.any(String), '2026-11-05']);
  expect(r).toMatchObject({ status: 'ready', maintenance: { kcal: 2100 } });
});

test('a Fitbit wearer is compared on HRV, never on a recovery score', async () => {
  credentials.list.mockResolvedValue([{ provider: 'fitbit', status: 'active' }]);
  hasConsentForProfile.mockResolvedValue(true);
  const light = (i) => i % 3 === 0;
  pool.query.mockResolvedValue([Array.from({ length: 30 }, (_, i) => [0, 1, 2].map((k) => ({ day: day(i), calories: light(i) ? 500 : 800, created_at: `${day(i)}T1${k}:00:00Z` }))).flat()]);
  const nights = Array.from({ length: 31 }, (_, i) => i).slice(1);
  fitbit.nightHistory.mockResolvedValue({
    sleep: nights.map((i) => ({ date: day(i), start: `${day(i)}T03:00:00Z`, end: `${day(i)}T10:00:00Z`, nap: false, main: true, hours_asleep: 7 })),
    hrv: nights.map((i) => ({ date: day(i), hrv_ms: light(i - 1) ? 40 : 46 })),
  });
  const r = await fuel.analyze(7, { now: new Date('2026-11-05T15:00:00Z') });
  expect(r).toMatchObject({ status: 'ready', source: 'Fitbit', metric: 'avgHrv', maintenance: null, light: { avg: 40, othersAvg: 46, gap: -6 } });
  expect(r.sentence).toMatch(/overnight HRV averaged 40 ms, 6 ms lower/);
  expect(r.sentence).not.toMatch(/recovery/i);
  expect(whoop.sleepHistory).not.toHaveBeenCalled();
});

test('with only a scale, nothing is said about nights', () => {
  const r = fuel.summarize({ days: days(5), weights: [], scoreByDay: new Map(), metric: null });
  expect(fuel.sentence(r)).toMatch(/compare your food with your weight/);
});

test('chat hears it only when asked about it', async () => {
  expect(await fuel.promptLine(1, 'log a banana')).toBeNull();
  expect(credentials.list).not.toHaveBeenCalled();
});
