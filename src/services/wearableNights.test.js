jest.mock('./connectors/whoop', () => ({ sleepHistory: jest.fn() }));
jest.mock('./connectors/fitbit', () => ({ nightHistory: jest.fn() }));
jest.mock('./credentials', () => ({ list: jest.fn() }));
jest.mock('./consent', () => ({ hasConsentForProfile: jest.fn() }));
const credentials = require('./credentials');
const { hasConsentForProfile } = require('./consent');
const nights = require('./wearableNights');

test('only an active, consented wearable is chosen, WHOOP first', async () => {
  hasConsentForProfile.mockResolvedValue(true);
  credentials.list.mockResolvedValue([{ provider: 'whoop', status: 'needs_reauth' }, { provider: 'fitbit', status: 'active' }]);
  expect((await nights.linkedFor(1)).source).toBe('fitbit');
  credentials.list.mockResolvedValue([{ provider: 'whoop', status: 'active' }, { provider: 'fitbit', status: 'active' }]);
  expect((await nights.linkedFor(1)).source).toBe('whoop');
  hasConsentForProfile.mockResolvedValue(false);
  expect((await nights.linkedFor(1)).source).toBeNull();
});

test('a day of HRV belongs to one night: the main sleep, never a nap or a fragment', () => {
  const s = (over) => ({ date: '2026-12-10', start: '2026-12-10T04:00:00Z', end: '2026-12-10T11:00:00Z', nap: false, main: false, hours_asleep: 2, ...over });
  const out = nights.fromFitbit({
    sleep: [s({ hours_asleep: 3 }), s({ main: true, hours_asleep: 2.5 }), s({ nap: true, hours_asleep: 9 }), s({ date: '2026-12-09', hours_asleep: 7 })],
    hrv: [{ date: '2026-12-10', hrv_ms: 41 }],
  });
  expect(out).toEqual([
    expect.objectContaining({ date: '2026-12-10', hours: 2.5, hrv: 41 }),
    expect.objectContaining({ date: '2026-12-09', hours: 7, hrv: null }),
  ]);
});
