jest.mock('../helpers/db', () => ({ query: jest.fn() }));
jest.mock('./connectors/googleCalendar', () => ({ collectEvents: jest.fn(), displayTimeZone: () => 'America/New_York' }));
jest.mock('./travel', () => ({ locate: jest.fn(), homeOf: jest.fn(), driveBetween: jest.fn(), currentFix: jest.fn() }));
const pool = require('../helpers/db');
const calendar = require('./connectors/googleCalendar');
const travel = require('./travel');
const leaveBy = require('./leaveBy');

const HOME = { latitude: 35.6, longitude: -80.8 };
const AWAY = { latitude: 35.2, longitude: -80.8 };
const PARK = { id: 'park', name: 'Clague Park', latitude: 35.8, longitude: -80.9 };
const START = '2026-12-05T18:00:00Z';
const at = (minutesBefore) => new Date(Date.parse(START) - minutesBefore * 60_000);
const event = (o = {}) => ({ id: 'e1', title: 'Soccer', start: START, location: 'Clague Park', ...o });

beforeEach(() => {
  jest.resetAllMocks();
  leaveBy.reset();
  pool.query.mockResolvedValue([[]]);
  calendar.collectEvents.mockResolvedValue({ events: [event()], calendars: [] });
  travel.locate.mockResolvedValue(PARK);
  travel.homeOf.mockResolvedValue(HOME);
  travel.currentFix.mockResolvedValue(HOME);
  travel.driveBetween.mockImplementation(async (from) => ({ minutes: from === HOME ? 30 : 55 }));
});

test('a 30 minute drive is told about 12 minutes before leaving, not before', async () => {
  expect(await leaveBy.due(1, { now: at(50) })).toBeNull(); // leave at 35 before, told at 47
  const out = await leaveBy.due(1, { now: at(47) });
  expect(out.hits[0]).toMatchObject({ minutes: 30, from: 'home', located: true, leaveAt: at(35).getTime() });
});

test('the phone is not asked until near the time', async () => {
  expect(await leaveBy.due(1, { now: at(90) })).toBeNull();
  expect(travel.currentFix).not.toHaveBeenCalled();
  await leaveBy.due(1, { now: at(74) });
  expect(travel.currentFix).toHaveBeenCalledTimes(1);
});

test('being farther away than home moves it earlier', async () => {
  travel.currentFix.mockResolvedValue(AWAY);
  const out = await leaveBy.due(1, { now: at(70) });
  expect(out.hits[0]).toMatchObject({ minutes: 55, from: 'here' });
});

test('already there says nothing; no answer measures from home', async () => {
  travel.currentFix.mockResolvedValue({ latitude: 35.8, longitude: -80.9 });
  expect(await leaveBy.due(1, { now: at(20) })).toBeNull();
  travel.currentFix.mockResolvedValue(null);
  expect((await leaveBy.due(1, { now: at(45) })).hits[0]).toMatchObject({ from: 'home', located: false });
});

test('a preview never asks the phone', async () => {
  await leaveBy.due(1, { now: at(45), ask: false });
  expect(travel.currentFix).not.toHaveBeenCalled();
});

test('video calls, all-day events, others\' flights and long trips are not drives', async () => {
  calendar.collectEvents.mockResolvedValue({ events: [
    event({ location: 'https://zoom.us/j/1' }), event({ location: 'Microsoft Teams Meeting' }), event({ allDay: true }),
    event({ title: 'Flight to Denver', location: 'CLT Airport', shared: true }), event({ location: null }),
  ] });
  expect(await leaveBy.due(1, { now: at(45) })).toBeNull();
  expect(travel.locate).not.toHaveBeenCalled();
  calendar.collectEvents.mockResolvedValue({ events: [event()] });
  travel.driveBetween.mockResolvedValue({ minutes: 200 });
  expect(await leaveBy.due(1, { now: at(45) })).toBeNull();
});

test('two at once are both told, and one already said does not hide the other', async () => {
  const other = event({ id: 'e2', title: 'Party' });
  calendar.collectEvents.mockResolvedValue({ events: [event(), other] });
  expect((await leaveBy.due(1, { now: at(45) })).hits).toHaveLength(2);
  pool.query.mockResolvedValue([[{ dedupe_key: `leave:${leaveBy._test.keyOf(event())}` }]]);
  expect((await leaveBy.due(1, { now: at(45) })).hits.map((h) => h.event.title)).toEqual(['Party']);
});

test('books the first look and the telling, then only the measured telling', async () => {
  const until = at(10);
  expect(await leaveBy.wakes(1, { now: at(100), until })).toEqual([at(75), at(47)]);
  travel.currentFix.mockResolvedValue(AWAY);
  await leaveBy.due(1, { now: at(75) });
  expect(await leaveBy.wakes(1, { now: at(75), until })).toEqual([at(72)]);
});

test('with no home, the first look is 90 minutes out', async () => {
  travel.homeOf.mockResolvedValue(null);
  expect(await leaveBy.due(1, { now: at(120) })).toBeNull();
  expect(travel.currentFix).not.toHaveBeenCalled();
  expect(await leaveBy.wakes(1, { now: at(120), until: at(10) })).toEqual([at(90)]);
});
