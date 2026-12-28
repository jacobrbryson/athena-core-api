/**
 * Setup for offline Athena on a kid's Windows PC, downloadable from the
 * Companion site by a signed-in adult. Small (a few MB): setup checks the PC
 * and fetches the model itself. Published by kids-pc/publish-windows.mjs.
 *
 * Holding the file grants nothing: it reaches no account, and installing needs
 * an administrator password on that PC.
 */
module.exports = require("./appRelease")({
	manifest: "windows/latest.json",
	object: /^windows\/AthenaSetup-[\w.-]+\.exe$/,
	filename: () => "AthenaSetup.exe",
	responseType: "application/vnd.microsoft.portable-executable",
	missing: "The Windows setup file has not been published yet",
});
