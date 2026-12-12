jest.mock('./credentials', () => ({ list: jest.fn() }));
jest.mock('./consent', () => ({ hasConsentForProfile: jest.fn() }));
jest.mock('./connectors/googleCalendar', () => ({ collectEvents: jest.fn(), displayTimeZone: () => 'America/New_York' }));
jest.mock('./connectors/whoop', () => ({ listRecovery: jest.fn(), listSleep: jest.fn(), listCycles: jest.fn() }));
jest.mock('./connectors/fitbit', () => ({ summary: jest.fn() }));
jest.mock('./connectors/vesync', () => ({ bodySummary: jest.fn() }));
jest.mock('./integration', () => ({ getStatus: jest.fn(), getUsableCredentials: jest.fn(), canWriteChores: jest.fn(), PROVIDER_FAMILY_CHORES: 'family_chores' }));
jest.mock('./familyChores', () => ({ getChores: jest.fn() }));
jest.mock('./connectors/work', () => ({ jira: jest.fn(), slack: jest.fn() }));
jest.mock('./connectors/context', () => ({ technicalDetail: () => null }));
jest.mock('./emailTriage', () => ({ summary: jest.fn() }));
// Unmocked, it loads the real MySQL pool, whose idle timer keeps Jest from exiting.
jest.mock('./emailSync', () => ({ syncIfStale: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./familyHealth', () => ({ activeFor: jest.fn().mockResolvedValue([]) }));
jest.mock('./connectors/googleKeep', () => ({ groceries: jest.fn() }));
const credentials = require('./credentials');
const consent = require('./consent');
const calendar = require('./connectors/googleCalendar');
const whoop = require('./connectors/whoop');
const fitbit = require('./connectors/fitbit');
const vesync = require('./connectors/vesync');
const work = require('./connectors/work');
const integration = require('./integration');
const chores = require('./familyChores');
const emailTriage = require('./emailTriage');
const familyHealth = require('./familyHealth');
const keep = require('./connectors/googleKeep');
const { getDashboard } = require('./dashboard');
beforeEach(() => {
  jest.resetAllMocks();
  credentials.list.mockResolvedValue([]);
  consent.hasConsentForProfile.mockResolvedValue(false);
  integration.getStatus.mockResolvedValue({ connected: false });
  integration.canWriteChores.mockResolvedValue(false);
  familyHealth.activeFor.mockResolvedValue([]);
});
test('unlinked sources remain explicit and make no provider calls', async () => {
  const result = await getDashboard(42, { googleId: 'caller' });
  expect(result.calendar.status).toBe('not_connected');
  expect(result.emailTriage.status).toBe('not_connected');
  expect(calendar.collectEvents).not.toHaveBeenCalled();
  expect(emailTriage.summary).not.toHaveBeenCalled();
});
test('the grocery list is read only when Keep is linked, and the regulars are only counted', async () => {
  let result = await getDashboard(42, {});
  expect(result.groceries.status).toBe('not_connected');
  expect(keep.groceries).not.toHaveBeenCalled();
  credentials.list.mockResolvedValue([{ provider: 'google_keep', status: 'active' }]);
  keep.groceries.mockResolvedValue({
    lists: [{ title: 'Groceries', toBuy: ['Turkey'], recentlyBought: [], usuallyBuys: ['Eggs', 'Milk'] }],
    otherTitles: ['Christmas gifts'],
  });
  result = await getDashboard(42, {});
  expect(result.groceries).toMatchObject({
    status: 'ready',
    data: { lists: [{ title: 'Groceries', toBuy: ['Turkey'], usualCount: 2 }], appUrl: 'https://keep.google.com/' },
  });
  // Other lists shared with Athena never reach the page.
  expect(JSON.stringify(result.groceries)).not.toContain('Christmas');
});
test('health data is not read when consent is missing', async () => {
  credentials.list.mockResolvedValue([{ provider: 'whoop', status: 'active' }]);
  const result = await getDashboard(42, {});
  expect(result.recovery.status).toBe('consent_required');
  expect(whoop.listRecovery).not.toHaveBeenCalled();
});
test('one failed health endpoint leaves successful metrics intact', async () => {
  credentials.list.mockResolvedValue([{ provider: 'whoop', status: 'active' }]);
  consent.hasConsentForProfile.mockResolvedValue(true);
  whoop.listRecovery.mockResolvedValue([{ date: '2026-09-18', recovery_score: 0 }]);
  whoop.listSleep.mockRejectedValue(new Error('down'));
  whoop.listCycles.mockResolvedValue([]);
  const result = await getDashboard(42, {});
  expect(result.recovery.data[0].recovery_score).toBe(0);
  expect(result.sleep).toMatchObject({ status: 'error', data: null });
  expect(result.strain).toMatchObject({ status: 'ready', data: [] });
  expect(whoop.listRecovery).toHaveBeenCalledWith(42, expect.anything());
});
test('calendar drops ended events but retains ongoing and all-day events in its own zone', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-09-19T01:00:00Z'));
  credentials.list.mockResolvedValue([{ provider: 'google_calendar', status: 'active' }]);
  calendar.collectEvents.mockResolvedValue({ calendars: [], events: [
    { id: 'ended', start: '2026-09-18T09:00:00-04:00', end: '2026-09-18T10:00:00-04:00' },
    { id: 'ongoing', start: '2026-09-18T20:00:00-04:00', end: '2026-09-18T22:00:00-04:00' },
    { id: 'all-day', allDay: true, start: '2026-09-18', end: '2026-09-19' },
  ] });
  try { const result = await getDashboard(42, {}); expect(result.calendar.data.events.map(e => e.id)).toEqual(['ongoing', 'all-day']); }
  finally { jest.useRealTimers(); }
});
test('credential lookup failure is not represented as disconnected or empty', async () => {
  credentials.list.mockRejectedValue(new Error('database down'));
  expect((await getDashboard(42, {})).calendar.status).toBe('error');
});
test('family chores uses only the resolved caller’s linked player and strips token material', async () => {
  integration.getStatus.mockResolvedValue({ connected: true });
  integration.getUsableCredentials.mockResolvedValue({ token: 'private-token', playerId: 'p42', baseUrl: 'https://chores.example.com', displayName: 'Person' });
  chores.getChores.mockImplementation(async (_p, q) => q.status === 'completed'
    ? [{ id: 'c1', title: 'Walk dog', completed: true, status: 'Approved', privateField: 'secret' }] : []);
  const result = await getDashboard(42, { googleId: 'caller' });
  expect(integration.getUsableCredentials).toHaveBeenCalledWith(42);
  expect(chores.getChores).toHaveBeenCalledWith('p42', expect.anything(), expect.anything());
  expect(JSON.stringify(result)).not.toContain('private-token');
  expect(JSON.stringify(result)).not.toContain('secret');
  expect(result.familyChores.data.chores[0]).toEqual({ id: 'c1', title: 'Walk dog', completed: true, status: 'Approved', dueDate: null });
  expect(result.familyChores.data.appUrl).toBe('https://chores.example.com');
});
test('family chores says whether the checkbox can write, with the reconnect link when it cannot', async () => {
  integration.getStatus.mockResolvedValue({ connected: true });
  const creds = { token: 't', playerId: 'p42', baseUrl: 'https://chores.example.com/', displayName: 'Person' };
  integration.getUsableCredentials.mockResolvedValue(creds);
  chores.getChores.mockResolvedValue([]);
  integration.canWriteChores.mockResolvedValue(false);
  let result = await getDashboard(42, {});
  expect(integration.canWriteChores).toHaveBeenCalledWith(42, creds);
  expect(result.familyChores.data.canComplete).toBe(false);
  expect(result.familyChores.data.reconnectUrl).toBe('https://chores.example.com/profile?tab=integrations');
  integration.canWriteChores.mockRejectedValue(new Error('down'));
  result = await getDashboard(42, {});
  expect(result.familyChores).toMatchObject({ status: 'ready', data: { canComplete: false } });
  integration.canWriteChores.mockResolvedValue(true);
  result = await getDashboard(42, {});
  expect(result.familyChores.data.canComplete).toBe(true);
});
test('family chores shows overdue open chores, not only ones due exactly today', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-10-14T16:00:00Z'));
  integration.getStatus.mockResolvedValue({ connected: true });
  integration.getUsableCredentials.mockResolvedValue({ token: 't', playerId: 'p42', baseUrl: 'https://chores.example.com', displayName: 'Person' });
  chores.getChores.mockImplementation(async (_p, q) => q.status === 'open' ? [
    { title: 'Tomorrow', dueDate: '2026-10-15', status: 'Open', completed: false },
    { title: 'Today', dueDate: '2026-10-14', status: 'Open', completed: false },
    { title: 'Overdue', dueDate: '2026-08-29', status: 'Open', completed: false },
    { title: 'Undated', dueDate: null, status: 'Open', completed: false },
  ] : []);
  try {
    const result = await getDashboard(42, {});
    expect(result.familyChores.data.chores.map(c => c.title)).toEqual(['Undated', 'Overdue', 'Today']);
  } finally { jest.useRealTimers(); }
});
test('the VeSync scale feeds the body section behind health consent', async () => {
  credentials.list.mockResolvedValue([{ provider: 'vesync', status: 'active' }]);
  let result = await getDashboard(42, {});
  expect(result.body.status).toBe('consent_required');
  expect(vesync.bodySummary).not.toHaveBeenCalled();
  consent.hasConsentForProfile.mockResolvedValue(true);
  vesync.bodySummary.mockResolvedValue({ latest: { weight_kg: 80 }, weighIns: [{ weight_kg: 80 }] });
  result = await getDashboard(42, {});
  expect(result.body).toMatchObject({ status: 'ready', data: { latest: { weight_kg: 80 } } });
});
test('Fitbit is its own section, behind the link and health consent', async () => {
  credentials.list.mockResolvedValue([{ provider: 'fitbit', status: 'active' }]);
  let result = await getDashboard(42, {});
  expect(result.fitbit.status).toBe('consent_required');
  expect(fitbit.summary).not.toHaveBeenCalled();
  consent.hasConsentForProfile.mockResolvedValue(true);
  fitbit.summary.mockResolvedValue({ days: [], sleep: [], workouts: [], unavailable: [] });
  result = await getDashboard(42, {});
  expect(result.fitbit).toMatchObject({ status: 'ready', data: { days: [] } });
  expect(result.recovery.status).toBe('not_connected');
});
