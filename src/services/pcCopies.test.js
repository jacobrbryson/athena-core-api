jest.mock('../helpers/db', () => ({ query: jest.fn(async () => [[]]) }));
jest.mock('./audience', () => ({ audienceForProfile: jest.fn(async () => 'adult') }));
jest.mock('./familyPeople', () => ({ isoDay: (v) => v || null }));
jest.mock('./connectors/http', () => ({ isNotConnected: (e) => e.code === 'not_connected' }));
jest.mock('./connectors/googleCalendar', () => ({ collectEvents: jest.fn(async () => ({ events: [], timeMax: 'T', truncated: false })) }));
jest.mock('./connectors/googleTasks', () => ({ collectTasks: jest.fn(async () => ({ lists: [], tasks: [], failed: [] })) }));
const calendar = require('./connectors/googleCalendar'), tasks = require('./connectors/googleTasks');
const { audienceForProfile } = require('./audience');
const pool = require('../helpers/db');
const { copiesFor, eventLine, lastDay } = require('./pcCopies');

beforeEach(() => { jest.clearAllMocks(); jest.spyOn(console, 'warn').mockImplementation(() => {}); });

test("a child's PC gets nothing, and nothing is read for it", async () => {
  audienceForProfile.mockResolvedValueOnce('child');
  expect(await copiesFor(9)).toBeNull();
  expect(calendar.collectEvents).not.toHaveBeenCalled(); expect(tasks.collectTasks).not.toHaveBeenCalled(); expect(pool.query).not.toHaveBeenCalled();
});

test('an event keeps its title, time and place, and nothing else', () => {
  const item = eventLine({ id: 'x', title: 'Dentist\n<b>', start: '2026-12-28T15:00:00Z', end: '2026-12-28T16:00:00Z', allDay: false, location: 'Main St', description: 'secret', attendees: 4, shared: true, calendar: 'Family' });
  expect(item).toEqual({ text: 'Dentist <b>, at Main St (Family calendar)', from: '2026-12-28T15:00:00Z', to: '2026-12-28T16:00:00Z', all_day: false });
});

test('an all-day event ends on its last day, not the day after', () => {
  expect(lastDay('2026-12-28', '2026-12-29')).toBe('2026-12-28');
  expect(lastDay('2026-12-28', '2027-01-02')).toBe('2027-01-01');
  expect(lastDay('2026-12-28', undefined)).toBe('2026-12-28');
});

test('one source failing, unlinked or slow says so and leaves the others alone', async () => {
  calendar.collectEvents.mockRejectedValueOnce(new Error('503'));
  tasks.collectTasks.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'not_connected' }));
  expect(await copiesFor(7)).toEqual({ calendar: { state: 'failed', items: [] }, tasks: { state: 'off', items: [] }, family: { state: 'ok', items: [] } });
  calendar.collectEvents.mockReturnValueOnce(new Promise(() => {}));
  expect((await copiesFor(7, { patience: 20 })).calendar.state).toBe('failed');
});

test('a list that could not be read is a failure, not an empty list; done tasks stay out', async () => {
  tasks.collectTasks.mockResolvedValueOnce({ lists: [], tasks: [], failed: ['House'] });
  expect((await copiesFor(7)).tasks.state).toBe('failed');
  tasks.collectTasks.mockResolvedValueOnce({ lists: [1, 2], failed: [], tasks: [{ title: 'b', list: 'House' }, { title: 'a', list: 'Work', due: '2026-12-30', notes: 'secret' }, { title: 'c', list: 'Work', done: true }] });
  expect((await copiesFor(7)).tasks.items).toEqual([{ text: 'a (Work)', from: '2026-12-30', to: null, all_day: true }, { text: 'b (House)', from: null, to: null, all_day: true }]);
});

test('a cut-off calendar only speaks for the time it covers', async () => {
  calendar.collectEvents.mockResolvedValueOnce({ truncated: true, timeMax: 'T', events: [{ title: 'a', start: '2026-12-28', allDay: true }, { title: 'b', start: '2026-12-30T10:00:00Z' }] });
  expect((await copiesFor(7)).calendar.until).toBe('2026-12-30T10:00:00Z');
});
