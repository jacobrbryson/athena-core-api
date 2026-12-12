const oauth = require("./oauth");
const { getProvider } = require("./registry");
const readCache = require('../readCache');

/**
 * Authenticated HTTP to a linked provider's API.
 *
 * Every Phase 4 connector goes through here so token resolution, refresh,
 * timeouts, and the "the user must reconnect" signal are handled once.
 *
 * Two failure modes callers care about, both typed so a context builder can
 * skip a provider without special-casing strings:
 *   not_connected  — nothing linked, or the link needs re-authorization
 *   provider_error — the provider answered, but not usefully
 */

const REQUEST_TIMEOUT_MS = 12000;
// Cache only the existing, bounded connector reads. New endpoints opt in here
// after their freshness and response sensitivity have been considered.
const CACHEABLE_READS = {
	google_calendar: /^\/(?:users\/me\/calendarList|calendars\/[^/]+\/events)$/,
	whoop: /^\/v2\/(?:user\/profile\/basic|recovery|activity\/(?:sleep|workout)|cycle)$/,
	gmail: /^\/users\/me\/(?:profile|messages(?:\/[^/]+)?)$/,
	jira: /^\/(?:oauth\/token\/accessible-resources|ex\/jira\/[^/]+\/rest\/api\/3\/search\/jql)$/,
	slack: /^\/(?:auth\.test|search\.messages)$/,
	fitbit: /^\/users\/me\/dataTypes\/[a-z0-9-]+\/dataPoints:(?:reconcile|dailyRollUp)$/,
};
// POSTs that only read: Google Health takes a daily total's date range in a
// body. Named exactly, because everything else that isn't a GET is a write and
// fences the cache on both sides.
const READ_POSTS = {
	fitbit: /^\/users\/me\/dataTypes\/[a-z0-9-]+\/dataPoints:dailyRollUp$/,
};
const MINUTE = 60_000;
// How long a cached read may stand, by how fast the source actually changes.
// WHOOP recovery and sleep are scored once a day and their webhooks clear the
// cache when a new score lands, so hours are safe; cycles accrue strain all
// day and have no webhook, so they get an hour. Mail stays short: a stale inbox
// is the complaint, not the saving.
const CACHE_TTL_MS = {
	whoop: path => (/^\/v2\/(?:recovery|activity\/sleep|user\/profile\/basic)$/.test(path) ? 6 * 60 * MINUTE : 60 * MINUTE),
	google_calendar: () => 5 * MINUTE,
	jira: () => 2 * MINUTE,
	slack: () => MINUTE,
	gmail: () => 30_000,
	// Steps and workouts build up all day; last night's numbers settle once the
	// watch has synced, which can be any time in the morning.
	fitbit: path => (/\/(?:steps|active-zone-minutes|exercise)\//.test(path) ? 15 * MINUTE : 60 * MINUTE),
};
const cacheTtl = (providerId, path) => CACHE_TTL_MS[providerId]?.(path) ?? 30_000;

function httpError(message, status, code) {
	return Object.assign(new Error(message), { status, code });
}

/**
 * Join a provider's apiBase with a root-relative path.
 *
 * Concatenated rather than resolved with `new URL(path, base)`, because that
 * form discards a path prefix on the base — Whoop's base ends in /developer,
 * and "/v2/recovery" would silently resolve to the host root.
 */
function buildUrl(base, path, query) {
	if (typeof path !== "string" || !path.startsWith("/")) {
		throw httpError("Path must be root-relative", 400, "bad_path");
	}
	if (path.includes("://") || path.includes("..")) {
		throw httpError("Path must not contain a host or traversal", 400, "bad_path");
	}
	const url = new URL(`${base.replace(/\/$/, "")}${path}`);
	for (const [key, value] of Object.entries(query || {})) {
		if (value === undefined || value === null || value === "") continue;
		url.searchParams.set(key, String(value));
	}
	return url.toString();
}

/**
 * Reasons a provider answers 403 that have nothing to do with the grant.
 *
 * Google Calendar says 403 for a rate limit, for quota, and for a single
 * calendar the account can see but not read in detail — a subscribed
 * holiday calendar, or one shared at free/busy access. None of those mean
 * the user revoked anything, and treating them as revocation tore down a
 * healthy link and sent the user back through consent, over and over.
 *
 * A 403 we cannot explain is still treated as the grant being gone, because
 * that is what an unexplained 403 usually is, and the flag is now
 * recoverable: the next refresh puts a wrongly-flagged link back to active.
 */
const NON_AUTH_403_REASONS = new Set([
	"ratelimitexceeded",
	"userratelimitexceeded",
	"dailylimitexceeded",
	"quotaexceeded",
	// Google's domain for every quota and rate-limit refusal.
	"usagelimits",
	"resource_exhausted",
	"backenderror",
	"forbiddenfornonorganizer",
	"notacalendaruser",
	"requiredaccesslevel",
	// The API is switched off in the Cloud project — a setup problem the
	// owner fixes in the console, not the person withdrawing consent. The
	// legacy shape says accessNotConfigured; newer APIs (People, for Google
	// Contacts) say SERVICE_DISABLED in error.details, and are refused this
	// way until enabled (2026-10-04: every Contacts lookup flagged the link).
	"accessnotconfigured",
	"service_disabled",
]);

/** Every reason-ish string a provider's error body offers, lowercased. */
function errorReasons(data) {
	const error = (data && data.error) || {};
	const list = Array.isArray(error.errors) ? error.errors : [];
	// google.rpc details (ErrorInfo) carry the machine-readable reason on the
	// newer Google APIs, which send no `errors` array at all.
	const details = Array.isArray(error.details) ? error.details : [];
	return [
		...list.map((e) => e && e.reason),
		...list.map((e) => e && e.domain),
		...details.map((d) => d && d.reason),
		error.status,
		typeof data?.error === "string" ? data.error : null,
	]
		.filter((v) => typeof v === "string")
		.map((v) => v.toLowerCase());
}

/**
 * The most specific thing the provider said about this failure.
 *
 * Google nests its message under `error`, so the flat read alone logged
 * [object Object] for exactly the errors worth reading.
 */
function providerDetail(data, status) {
	const error = data && data.error;
	return String(
		(data && data.error_description) ||
			(data && data.message) ||
			(error && typeof error === "object" ? error.message || error.status : error) ||
			`HTTP ${status}`
	);
}

/** True when this response says the user's grant is gone, not that this
 *  particular request was refused. */
function grantIsGone(status, data) {
	if (status === 401) return true;
	if (status !== 403) return false;
	return !errorReasons(data).some((r) => NON_AUTH_403_REASONS.has(r));
}

/**
 * One authenticated request against a provider's API.
 *
 * @param {number} profileId   whose credential to use
 * @param {string} providerId  registry id
 * @param {string} path        root-relative path, e.g. "/v2/recovery"
 * @param {boolean} [opts.invalidateOnAuthFailure=true]  whether a 401/403 may
 *        flag the whole link. False for reads that fan out over many
 *        sub-resources, where one of them failing says nothing about the link.
 * @returns {Promise<any>} parsed JSON body
 */
async function providerRequest(
	profileId,
	providerId,
	path,
	{ method = "GET", query, body, actor = "athena", invalidateOnAuthFailure = true, api = null } = {}
) {
	const provider = getProvider(providerId);
	let token;
	try {
		token = await oauth.accessToken(profileId, providerId, { actor });
	} catch (err) {
		// A credential we hold but cannot open. Reported as not_connected so
		// every caller's existing "skip this provider" path keeps working, but
		// tagged with `reason` so the grounding layer can say what actually
		// happened instead of telling the user to reconnect a healthy link.
		if (err && err.code === "credential_unreadable") {
			throw Object.assign(
				httpError(
					`${provider.label} credential cannot be read on this server`,
					409,
					"not_connected"
				),
				{ reason: "unreadable" }
			);
		}
		throw err;
	}
	if (!token) {
		throw Object.assign(
			httpError(`${provider.label} is not connected`, 409, "not_connected"),
			{ reason: "absent" }
		);
	}

	// A provider with several hosts names them in `apiBases`; the caller picks
	// one by name and never supplies a host (buildUrl refuses one in a path).
	let base = provider.apiBase;
	if (api) {
		base = provider.apiBases && provider.apiBases[api];
		if (!base) throw httpError(`${provider.label} has no API named ${api}`, 400, "bad_api");
	}
	const url = buildUrl(base, path, query);
	const namespace = `provider:${providerId}`;
	const load = async () => {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
		let response;
		try {
			response = await fetch(url, {
				method,
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: "application/json",
					...(body ? { "Content-Type": "application/json" } : {}),
				},
				body: body ? JSON.stringify(body) : undefined,
				signal: controller.signal,
			});
		} catch (err) {
			throw Object.assign(
				httpError(
					`${provider.label} request failed: ${err.message}`,
					504,
					"provider_error"
				),
				{ providerDetail: err.message }
			);
		} finally {
			clearTimeout(timer);
		}

		const text = await response.text();
		let data;
		try {
			data = text ? JSON.parse(text) : null;
		} catch {
			data = null;
		}

		// The body is parsed first because a 403 only means something once you
		// have read why the provider said it.
		if (grantIsGone(response.status, data)) {
			// The token was live as far as we knew, so the grant was revoked at the
			// provider. Flag it rather than retrying into the same wall.
			if (invalidateOnAuthFailure) {
				await oauth.invalidate(
					profileId,
					providerId,
					`provider returned ${response.status}`
				);
			}
			throw Object.assign(
				httpError(
					`${provider.label} access was revoked; reconnect required`,
					409,
					"not_connected"
				),
				{
					reason: "revoked",
					providerStatus: response.status,
					providerDetail: providerDetail(data, response.status),
				}
			);
		}

		if (!response.ok) {
			const detail = providerDetail(data, response.status);
			throw Object.assign(
				httpError(
					`${provider.label}: ${String(detail).slice(0, 200)}`,
					502,
					"provider_error"
				),
				// The provider's OWN status and wording, kept as fields rather than
				// only baked into our message, so the grounding layer can quote
				// them without unpicking a string we composed. Nothing reads these
				// without sanitizing first — see connectors/context.js.
				{ providerStatus: response.status, providerDetail: detail }
			);
		}
		return data;
	};
	// Resolve/audit the live credential above even on a cache hit. A token
	// change produces a new fingerprint; secrets never become database keys.
	// Only successful JSON GETs are reusable. Slack's ok:false is an error
	// despite HTTP 200, and must not be retained.
	const readPost = method === 'POST' && !!READ_POSTS[providerId]?.test(path);
	if (((method === 'GET' && !body) || readPost) && CACHEABLE_READS[providerId]?.test(path)) {
		const canonical = new URL(url);
		canonical.searchParams.sort();
		return readCache.read({ profileId, namespace,
			key: [canonical.toString(), readCache.hash(token), actor, invalidateOnAuthFailure, ...(readPost ? [body] : [])], ttlMs: cacheTtl(providerId, path) },
		async () => {
			const data = await load();
			if (data === null || data?.ok === false) {
				// Preserve the provider's normal response without caching it.
				throw Object.assign(new Error('Uncacheable provider response'), { uncachedData: data });
			}
			return data;
		}).catch(err => {
			if (Object.prototype.hasOwnProperty.call(err, 'uncachedData')) return err.uncachedData;
			throw err;
		});
	}
	if (method === 'GET' || method === 'HEAD' || readPost) return load();
	// No write is coalesced or cached. Fence reads on both sides, including
	// ambiguous network failures where a provider may have accepted the write.
	await readCache.invalidate(profileId, namespace);
	try { return await load(); }
	finally { await readCache.invalidate(profileId, namespace); }
}

const providerGet = (profileId, providerId, path, opts = {}) =>
	providerRequest(profileId, providerId, path, { ...opts, method: "GET" });

/** True for the "nothing usable is linked" case, which callers skip quietly. */
const isNotConnected = (err) => err && err.code === "not_connected";

/** Drop every cached read for one profile's provider — a push said it changed. */
const invalidateReads = (profileId, providerId) => readCache.invalidate(profileId, `provider:${providerId}`);

module.exports = { providerRequest, providerGet, isNotConnected, buildUrl, invalidateReads, cacheTtl };
