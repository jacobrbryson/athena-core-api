/**
 * A published install file (the Android app, the kids' PC setup), downloadable
 * by someone signed in. The file sits in the private release bucket beside a
 * small manifest its publish script writes last; the API mints a short-lived
 * signed URL and the device downloads straight from Cloud Storage. Never public.
 */
const BUCKET = () => process.env.ATHENA_ANDROID_BUCKET || "athena-android-releases";
const LINK_TTL_MS = 15 * 60 * 1000;
const MANIFEST_TTL_MS = 60 * 1000;

let storageClient = null;
function storage() {
	if (!storageClient) {
		const { Storage } = require("@google-cloud/storage");
		storageClient = new Storage({ projectId: process.env.GCP_PROJECT_ID || undefined });
	}
	return storageClient;
}

/**
 * @param {{ manifest: string, object: RegExp, filename: (version: string) => string,
 *           responseType: string, missing: string }} kind
 */
module.exports = function appRelease({ manifest, object, filename, responseType, missing }) {
	let cached = null; // { at, release }

	/** A manifest is trusted only as far as its shape: the object path is pinned. */
	function parseManifest(raw) {
		const m = typeof raw === "string" ? JSON.parse(raw) : raw;
		if (!m || !Number.isInteger(m.versionCode) || m.versionCode < 1) throw new Error("manifest has no versionCode");
		if (!object.test(String(m.object || ""))) throw new Error("manifest object path is invalid");
		if (!/^[a-f0-9]{64}$/.test(String(m.sha256 || ""))) throw new Error("manifest sha256 is invalid");
		return {
			versionCode: m.versionCode,
			versionName: String(m.versionName || m.versionCode).slice(0, 40),
			object: m.object,
			sha256: m.sha256,
			size: Number(m.size) || null,
			builtAt: m.builtAt || null,
			notes: m.notes ? String(m.notes).slice(0, 500) : null,
		};
	}

	/** The published release, or null when nothing has been published yet. */
	async function latest({ fresh = false } = {}) {
		if (!fresh && cached && Date.now() - cached.at < MANIFEST_TTL_MS) return cached.release;
		let release = null;
		try {
			const [buf] = await storage().bucket(BUCKET()).file(manifest).download();
			release = parseManifest(buf.toString("utf8"));
		} catch (err) {
			if (err.code !== 404) throw err;
		}
		cached = { at: Date.now(), release };
		return release;
	}

	/** What the app shows: everything but the storage path. */
	function describe(release) {
		if (!release) return { available: false };
		const { object, ...shown } = release;
		return { available: true, ...shown };
	}

	/** A download link that works for LINK_TTL_MS, for whoever holds it. */
	async function downloadLink(now = Date.now()) {
		const release = await latest();
		if (!release) throw Object.assign(new Error(missing), { status: 404 });
		const expires = now + LINK_TTL_MS;
		const name = filename(release.versionName.replace(/[^\w.-]/g, "_"));
		const [url] = await storage()
			.bucket(BUCKET())
			.file(release.object)
			.getSignedUrl({
				version: "v4",
				action: "read",
				expires,
				responseDisposition: `attachment; filename="${name}"`,
				responseType,
			});
		return { url, expiresAt: new Date(expires).toISOString(), versionCode: release.versionCode, versionName: release.versionName };
	}

	return {
		latest,
		describe,
		downloadLink,
		parseManifest,
		LINK_TTL_MS,
		_setStorage: (s) => {
			storageClient = s;
			cached = null;
		},
	};
};
