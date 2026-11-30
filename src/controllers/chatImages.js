/**
 * Images in chat: attach one, watch one being made, see it, keep or delete it
 * (services/chatImages). Adults only; every read goes through the store's
 * own rule about who may see an image.
 */
const { requireAdultActor } = require("../helpers/actor");
const store = require("../services/chatImages/store");
const studio = require("../services/chatImages/studio");

const refuse = (status, message) => Object.assign(new Error(message), { status });

function handler(run) {
	return async (req, res) => {
		const actor = await requireAdultActor(req, res);
		if (!actor) return;
		if (req.params.uuid && !store.UUID.test(req.params.uuid)) return res.status(404).json({ message: "Image not found" });
		try {
			const out = await run(actor, req, res);
			if (out !== undefined && !res.headersSent) res.json(out);
		} catch (err) {
			if (!err.status) console.warn("[chatImages] request failed:", err.code || err.message);
			if (res.headersSent) return res.destroy(err);
			res.status(err.status || 503).json({ message: err.status ? err.message : "Images are unavailable right now." });
		}
	};
}

const upload = handler(async (actor, req) => {
	const { imageBase64, kind, width, height, name } = req.body || {};
	if (typeof imageBase64 !== "string" || !imageBase64) throw refuse(400, "Add an image.");
	const buf = Buffer.from(imageBase64, "base64");
	return { image: await store.saveUpload({ profileId: actor.profileId, buf, kind: kind === "mask" ? "mask" : "upload", width, height, name }) };
});

const read = handler(async (actor, req) => {
	const row = await store.find(req.params.uuid, actor.profileId);
	if (!row) throw refuse(404, "Image not found");
	return { image: { ...store.shape(row), mine: Number(row.profile_id) === Number(actor.profileId) } };
});

const file = handler(async (actor, req, res) => {
	const row = await store.find(req.params.uuid, actor.profileId);
	const opened = row && store.openFile(row, { preview: req.query.preview !== undefined });
	if (!opened) throw refuse(404, "Image not found");
	res.set("Content-Type", opened.contentType);
	res.set("X-Content-Type-Options", "nosniff");
	// Never reused without asking: access can end, and an image can be deleted.
	res.set("Cache-Control", "private, no-store");
	opened.file
		.createReadStream()
		.on("error", (err) => {
			if (!res.headersSent) res.status(err?.code === 404 ? 404 : 503).end();
			else res.destroy(err);
		})
		.pipe(res);
});

const retry = handler(async (actor, req) => {
	const image = await studio.retry(req.params.uuid, actor.profileId);
	if (!image) throw refuse(409, "That image can't be retried.");
	return { image };
});

const library = handler(async (actor, req) => ({ images: await store.library(actor.profileId, { before: req.query.before }) }));

const remove = handler(async (actor, req) => {
	if (!(await store.remove(req.params.uuid, actor.profileId))) throw refuse(404, "Image not found");
	return { ok: true };
});

module.exports = { upload, read, file, retry, library, remove };
