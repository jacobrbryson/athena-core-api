jest.mock('uuid', () => ({ v4: () => 'test-uuid' }));
jest.mock('../helpers/db', () => ({ query: jest.fn().mockResolvedValue([{}]) }));
jest.mock('../security/access', () => ({ allowed: jest.fn() }));
const { recordCapabilities } = require('./devices');

test('a device report keeps the app version and whether notifications are on', async () => {
  const caps = await recordCapabilities(1, { app: { versionCode: 262721530, versionName: '2026.09.29.1530', notificationsOn: false } });
  expect(caps.app).toEqual({ versionCode: 262721530, versionName: '2026.09.29.1530', notificationsOn: false });
});

test('a malformed app report is dropped, and a missing one is null', async () => {
  expect((await recordCapabilities(1, { app: { versionCode: 'x', versionName: 5, notificationsOn: 'yes' } })).app)
    .toEqual({ versionCode: null, versionName: null, notificationsOn: null });
  expect((await recordCapabilities(1, {})).app).toBeNull();
});
