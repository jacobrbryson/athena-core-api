const release = require('./windowsRelease');
const android = require('./androidRelease');

const manifest = { versionCode: 263611501, versionName: '1.26.361.1501', object: 'windows/AthenaSetup-1.26.361.1501.exe', sha256: 'a'.repeat(64), size: 2100000 };

test('mints a short-lived link that downloads as the setup program', async () => {
  const signed = jest.fn(async () => ['https://storage.googleapis.com/signed']);
  const file = jest.fn(() => ({ download: async () => [Buffer.from(JSON.stringify(manifest))], getSignedUrl: signed }));
  release._setStorage({ bucket: () => ({ file }) });
  const now = Date.parse('2026-12-27T15:00:00Z');
  expect(await release.downloadLink(now)).toMatchObject({ url: 'https://storage.googleapis.com/signed', versionName: '1.26.361.1501' });
  expect(file.mock.calls.map((c) => c[0])).toEqual(['windows/latest.json', manifest.object]);
  expect(signed).toHaveBeenCalledWith(expect.objectContaining({ action: 'read', expires: now + 15 * 60 * 1000, responseDisposition: 'attachment; filename="AthenaSetup.exe"' }));
  expect(release.describe(await release.latest())).not.toHaveProperty('object');
});

test('says so when nothing is published', async () => {
  release._setStorage({ bucket: () => ({ file: () => ({ download: async () => { throw Object.assign(new Error('none'), { code: 404 }); } }) }) });
  expect(release.describe(await release.latest())).toEqual({ available: false });
  await expect(release.downloadLink()).rejects.toMatchObject({ status: 404 });
});

test('neither kind of release can point at the other', () => {
  expect(() => release.parseManifest({ ...manifest, object: 'android/Athena-1.apk' })).toThrow(/object path/);
  expect(() => release.parseManifest({ ...manifest, object: 'windows/../dreams/x.exe' })).toThrow(/object path/);
  expect(() => android.parseManifest(manifest)).toThrow(/object path/);
});
