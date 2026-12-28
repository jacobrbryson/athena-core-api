/**
 * The Android app, downloadable from the Companion site by someone signed in.
 *
 * The APK (~130 MB) lives in a private GCS bucket beside a small manifest,
 * `android/latest.json`, written by native-runtime/Tools/publish-android.mjs.
 * It is never public and never streamed through the API: Cloud Run caps a
 * response at 32 MiB, so the API mints a short-lived V4 signed URL and the
 * phone downloads straight from Cloud Storage. The link is the only thing a
 * second phone needs, which is what makes the QR code in "Phone & car" work
 * without signing in on that phone — and why it expires in minutes.
 *
 * Installing the app grants nothing: the phone still pairs with a code or
 * signs in before it can reach anyone's data.
 */
module.exports = require("./appRelease")({
	manifest: "android/latest.json",
	object: /^android\/Athena-[\w.-]+\.apk$/,
	filename: (version) => `Athena-${version}.apk`,
	responseType: "application/vnd.android.package-archive",
	missing: "No Android release has been published yet",
});
