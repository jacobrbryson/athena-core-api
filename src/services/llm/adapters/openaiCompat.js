/**
 * OpenAI-compatible adapter (Orcwood tier).
 *
 * Speaks the /v1/chat/completions + /v1/embeddings dialect that Ollama, vLLM,
 * llama.cpp server and LM Studio all implement, so any of them can back an
 * Orcwood endpoint with no code change.
 */

/**
 * Gemini-style contents -> OpenAI messages.
 *
 * The chat prompt builder hands the router a JSON *string* of Gemini contents.
 * Gemini receives that string verbatim (legacy behavior, preserved in the
 * Gemini adapter); local models do much better with real roles, so here we
 * unpack it back into a proper message list when it parses.
 */
function toMessages(contents) {
	let list = contents;
	if (typeof contents === "string") {
		try {
			const parsed = JSON.parse(contents);
			list = Array.isArray(parsed) && parsed.every((c) => c && c.role) ? parsed : null;
		} catch {
			list = null;
		}
		if (!list) return [{ role: "user", content: contents }];
	}
	if (!Array.isArray(list)) throw new Error("Invalid contents format.");

	return list.map((c) => {
		const role = c.role === "model" ? "assistant" : c.role === "system" ? "system" : "user";
		const parts = Array.isArray(c.parts) ? c.parts : [];
		const hasImage = parts.some((p) => p?.inlineData?.data);
		if (!hasImage) {
			return { role, content: parts.map((p) => p?.text || "").join("\n") };
		}
		return {
			role,
			content: parts
				.map((p) => {
					if (p?.inlineData?.data) {
						const mime = p.inlineData.mimeType || "image/jpeg";
						return {
							type: "image_url",
							image_url: { url: `data:${mime};base64,${p.inlineData.data}` },
						};
					}
					return p?.text ? { type: "text", text: p.text } : null;
				})
				.filter(Boolean),
		};
	});
}

/**
 * Reasoning models (Qwen3, DeepSeek-R1 distills) emit <think>…</think> before
 * the answer, and small models like to fence JSON in ```json blocks. Strip
 * both so callers get the bare payload.
 */
function cleanOutput(text, json) {
	let out = String(text || "")
		.replace(/<think>[\s\S]*?<\/think>/gi, "")
		.trim();
	if (json) {
		const fenced = out.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
		if (fenced) out = fenced[1].trim();
	}
	return out;
}

/**
 * The endpoint's API key. An Orcwood box carries it inline; a hosted provider
 * names a secret instead, so a rotated key is picked up at call time (through
 * the cached resolver) rather than at deploy time.
 */
async function resolveKey(endpoint) {
	if (endpoint.apiKey) return endpoint.apiKey;
	if (!endpoint.apiKeySecret) return "";
	return (await require("../../secrets").getSecret(endpoint.apiKeySecret)) || "";
}

/**
 * The tailnet route to a home model box (owner-authorized 2026-11-14: Ollama
 * on the desktop as the fallback when the cloud models are down).
 *
 * Cloud Run reaches the tailnet only through tailscaled's local HTTP proxy
 * (tailscale-start.sh). Only an endpoint config.js marked `tailnet` gets it,
 * and only for a fixed https *.ts.net base URL — re-checked here, since this
 * is the code that opens the connection. The model never picks an address.
 * No other provider traffic (Gemini, OpenAI) goes through the proxy.
 */
const TAILNET_PROXY = "http://127.0.0.1:1055";
let tailnetAgent;

function dispatcherFor(endpoint) {
	if (!endpoint.tailnet || endpoint.tailnet === "direct") return undefined;
	const url = new URL(endpoint.baseUrl);
	if (endpoint.tailnet !== TAILNET_PROXY || url.protocol !== "https:" || !url.hostname.endsWith(".ts.net")) {
		throw new Error(`${endpoint.id}: invalid tailnet configuration`);
	}
	if (!tailnetAgent) {
		const { ProxyAgent } = require("undici");
		tailnetAgent = new ProxyAgent(TAILNET_PROXY);
	}
	return tailnetAgent;
}

async function post(endpoint, path, body, timeoutMs) {
	await require("../../../security/access").assertModelAccess();
	const apiKey = await resolveKey(endpoint);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs || endpoint.timeoutMs);
	try {
		const res = await fetch(`${endpoint.baseUrl}${path}`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
			},
			body: JSON.stringify(body),
			signal: controller.signal,
			redirect: "error",
			dispatcher: dispatcherFor(endpoint),
		});
		if (!res.ok) {
			const detail = await res.text().catch(() => "");
			throw new Error(`${endpoint.id} ${path} -> HTTP ${res.status} ${detail.slice(0, 200)}`);
		}
		return await res.json();
	} catch (err) {
		if (err.name === "AbortError") throw new Error(`${endpoint.id} ${path} timed out`);
		throw err;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * OpenAI's strict structured outputs accept a narrower schema than Gemini's:
 * every object must list ALL its properties as required and forbid extras.
 * Our schemas are written the Gemini way (optional fields simply omitted from
 * `required`), so optional fields become nullable here — the model returns
 * null for them, which callers already treat as absent. maxItems is dropped:
 * strict mode doesn't take it, and the callers slice anyway.
 */
function toStrictSchema(schema) {
	if (!schema || typeof schema !== "object") return schema;
	if (Array.isArray(schema)) return schema.map(toStrictSchema);
	const out = {};
	for (const [k, v] of Object.entries(schema)) {
		// propertyOrdering is Gemini's field order (actions/registry.js
		// paramsSchema); strict mode would refuse a keyword it doesn't know.
		if (k === "maxItems" || k === "minItems" || k === "propertyOrdering") continue;
		out[k] = k === "properties" ? Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, toStrictSchema(sub)])) : toStrictSchema(v);
	}
	if (out.type === "object" && out.properties) {
		const required = new Set(schema.required || []);
		for (const [name, sub] of Object.entries(out.properties)) {
			if (!required.has(name) && typeof sub.type === "string") out.properties[name] = { ...sub, type: [sub.type, "null"] };
		}
		out.required = Object.keys(out.properties);
		out.additionalProperties = false;
	}
	return out;
}

/**
 * Can OpenAI enforce this schema strictly? Not when it has an object with no
 * declared properties — the reply schema's proposed_action.params, which each
 * action shapes for itself and its normalize() checks on the server. Strict
 * mode refuses such a schema outright (HTTP 400, seen 2026-11-16), so those
 * calls send the same schema non-strict: the model still follows it, and the
 * callers validate the reply as they do for every other model.
 */
function strictable(schema) {
	if (!schema || typeof schema !== "object") return true;
	if (Array.isArray(schema)) return schema.every(strictable);
	const isObject = schema.type === "object" || (Array.isArray(schema.type) && schema.type.includes("object"));
	if (isObject && !(schema.properties && Object.keys(schema.properties).length)) return false;
	return Object.values(schema).every(strictable);
}

/** Reasoning models (gpt-5*, o-series) reject any temperature but the default. */
const fixedTemperature = (model) => /^(gpt-5|gpt-6|o\d)/.test(String(model));

async function generate(endpoint, { task, contents, json = true, schema = null, temperature, maxOutputTokens }) {
	const model = endpoint.models[task] || endpoint.models.chat;
	if (!model) throw new Error(`${endpoint.id} has no model for task "${task}"`);

	const body = { model, messages: [{ role: "system", content: require("../../../security/mission").CORE_MISSION }, ...toMessages(contents)], stream: false };
	if (Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0) body.max_completion_tokens = maxOutputTokens;
	if (Number.isFinite(temperature) && !fixedTemperature(model)) body.temperature = temperature;
	if (json) {
		if (schema && endpoint.supportsJsonSchema) {
			const shaped = toStrictSchema(schema);
			body.response_format = { type: "json_schema", json_schema: { name: "athena", schema: shaped, strict: strictable(shaped) } };
		} else {
			body.response_format = { type: "json_object" };
		}
	}

	const data = await post(endpoint, "/chat/completions", body);
	const text = cleanOutput(data?.choices?.[0]?.message?.content, json);
	if (!text) throw new Error(`${endpoint.id} returned an empty completion`);
	return { text, model, usage: data?.usage || null };
}

async function embed(endpoint, texts, { model } = {}) {
	const name = model || endpoint.models.embed;
	if (!name) throw new Error(`${endpoint.id} has no embedding model`);
	const data = await post(endpoint, "/embeddings", { model: name, input: texts });
	const rows = Array.isArray(data?.data) ? [...data.data] : [];
	rows.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
	return rows.map((r) => r.embedding);
}

const IMAGE_MIME = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };

/**
 * Image generation (POST /images/generations).
 *
 * Goes through post(), so the access guard runs here exactly as it does for
 * text — this is a token-consuming path like any other.
 *
 * `response_format` is deliberately NOT sent: the GPT image models reject it
 * and always return base64, and sending it is an error rather than a no-op.
 * Older DALL-E models accept it but default to a URL, so reading b64_json with
 * a url fallback covers both without branching on the model name.
 */
async function image(endpoint, prompt, { size, quality, n = 1, outputFormat } = {}) {
	const model = endpoint.models.image;
	if (!model) throw new Error(`${endpoint.id} has no image model`);

	const body = { model, prompt, n: Math.min(Math.max(Number(n) || 1, 1), 4) };
	if (size) body.size = size;
	if (quality) body.quality = quality;
	if (outputFormat) body.output_format = outputFormat;

	const data = await post(endpoint, "/images/generations", body);
	const rows = Array.isArray(data?.data) ? data.data : [];
	const images = rows
		.map((row) => {
			if (row.b64_json) {
				return {
					b64: row.b64_json,
					mimeType: IMAGE_MIME[outputFormat] || "image/png",
					revisedPrompt: row.revised_prompt || null,
				};
			}
			// DALL-E without response_format=b64_json returns a short-lived URL.
			return row.url ? { url: row.url, revisedPrompt: row.revised_prompt || null } : null;
		})
		.filter(Boolean);

	if (!images.length) throw new Error(`${endpoint.id} returned no image data`);
	return { images, model, usage: data?.usage || null };
}

/** The events of a server-sent stream, as parsed JSON. */
async function* sseEvents(body) {
	const decoder = new TextDecoder();
	let pending = "";
	for await (const chunk of body) {
		const text = decoder.decode(chunk, { stream: true }).replace(/\r/g, "");
		pending += text;
		if (!text.includes("\n")) continue;
		// Blocks end at a blank line. A picture is one multi-megabyte block, so
		// only look for its end once a newline has arrived.
		let end;
		while ((end = pending.indexOf("\n\n")) >= 0) {
			const block = pending.slice(0, end);
			pending = pending.slice(end + 2);
			const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
			if (!data || data === "[DONE]") continue;
			try {
				yield JSON.parse(data);
			} catch {
				// A block we can't read is skipped; the final event decides.
			}
		}
	}
}

/** `refused`: the provider turned down what was asked, rather than failing. */
function studioError(message, { code = null, refused = false } = {}) {
	return Object.assign(new Error(message), { code, refused });
}
const REFUSED = /moderation|content_policy|safety|image_generation_user_error|invalid_image/i;

/**
 * Make or edit an image in conversation (POST /responses with the
 * image_generation tool). The mainline model reads `content` — words and
 * pictures together — writes the image prompt, and the image model draws.
 * `tool_choice` forces the tool, so this is always exactly an image call.
 * Nothing is stored at the provider (`store: false`).
 *
 * Goes through the same access check as post(): a token-consuming path like
 * any other. Streams, so `onPartial(Buffer, n)` can show the picture forming.
 * Resolves { b64, revisedPrompt, size, usage }.
 */
async function studio(endpoint, { instructions, content, mask = null, size, quality, background, action, safetyId, partials = 2, onPartial, timeoutMs = 300000 }) {
	await require("../../../security/access").assertModelAccess();
	const apiKey = await resolveKey(endpoint);
	const tool = { type: "image_generation", model: endpoint.models.studioImage, output_format: "png", partial_images: partials };
	if (size) tool.size = size;
	if (quality) tool.quality = quality;
	if (background) tool.background = background;
	if (action) tool.action = action;
	if (mask) tool.input_image_mask = { image_url: mask };
	const body = {
		model: endpoint.models.studio,
		instructions: `${require("../../../security/mission").CORE_MISSION}\n\n${instructions}`,
		input: [{ role: "user", content }],
		tools: [tool],
		tool_choice: { type: "image_generation" },
		store: false,
		stream: true,
		...(safetyId ? { safety_identifier: safetyId } : {}),
	};
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(`${endpoint.baseUrl}/responses`, {
			method: "POST",
			headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
			body: JSON.stringify(body),
			signal: controller.signal,
			redirect: "error",
		});
		if (!res.ok) {
			const detail = (await res.json().catch(() => null))?.error || {};
			throw studioError(`${endpoint.id} /responses -> HTTP ${res.status} ${String(detail.message || "").slice(0, 200)}`, {
				code: detail.code || null,
				refused: res.status === 400 || REFUSED.test(`${detail.type} ${detail.code}`),
			});
		}
		let image = null;
		let usage = null;
		let said = "";
		let n = 0;
		for await (const event of sseEvents(res.body)) {
			if (event.type === "response.image_generation_call.partial_image" && event.partial_image_b64 && onPartial) {
				// A preview is a nicety: failing to show one never loses the picture.
				Promise.resolve(onPartial(Buffer.from(event.partial_image_b64, "base64"), ++n)).catch(() => undefined);
			} else if (event.type === "response.output_item.done" && event.item?.type === "image_generation_call" && event.item.result) {
				image = event.item;
			} else if (event.type === "response.output_text.done" || event.type === "response.refusal.done") {
				said += event.text || event.refusal || "";
			} else if (event.type === "response.completed" || event.type === "response.incomplete") {
				const r = event.response || {};
				usage = { text: r.usage || null, image: r.tool_usage?.image_gen || null };
			} else if (event.type === "response.failed" || event.type === "error") {
				const e = event.response?.error || event.error || event;
				throw studioError(`${endpoint.id} image failed: ${String(e.message || e.code || "unknown").slice(0, 200)}`, {
					code: e.code || null,
					refused: REFUSED.test(`${e.type} ${e.code}`),
				});
			}
		}
		// It answered in words instead of a picture: that is a refusal.
		if (!image) throw studioError(`${endpoint.id} returned no image${said ? `: ${said.slice(0, 200)}` : ""}`, { code: said ? "no_image" : null, refused: !!said });
		return { b64: image.result, revisedPrompt: image.revised_prompt || null, size: image.size || null, usage };
	} catch (err) {
		if (err.name === "AbortError") throw new Error(`${endpoint.id} /responses timed out`);
		throw err;
	} finally {
		clearTimeout(timer);
	}
}

/** Cheap liveness probe used by the router's background health loop. */
async function probe(endpoint) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 4000);
	try {
		const apiKey = await resolveKey(endpoint);
		const res = await fetch(`${endpoint.baseUrl}/models`, {
			headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
			signal: controller.signal,
			redirect: "error",
			dispatcher: dispatcherFor(endpoint),
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = await res.json().catch(() => ({}));
		return (data?.data || []).map((m) => m.id).filter(Boolean);
	} finally {
		clearTimeout(timer);
	}
}

module.exports = {
	toStrictSchema, strictable, generate, embed, image, studio, probe, toMessages, cleanOutput, dispatcherFor };
