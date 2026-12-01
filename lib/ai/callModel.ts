import { PROVIDER_INFO, type AiProvider } from "@/lib/aiProviders";
import type { AiRuntime } from "@/lib/data/aiSettings";

/*
 * One call to whichever provider the MD or GM picked: Claude (Messages API),
 * Gemini (generateContent), ChatGPT and Qwen (OpenAI-style chat completions).
 * Plain fetch, no SDKs. Server only: it carries the decrypted key.
 */

export type ModelImage = { mime: string; base64: string };

export type ModelRequest = {
	system: string;
	text: string;
	images: ModelImage[];
	/** Ask for a JSON object back, where the provider supports a JSON mode. */
	json?: boolean;
	/** Overrides the saved output limit, e.g. for a connection test. */
	maxOutputTokens?: number;
	timeoutMs?: number;
};

export type ModelUsage = {
	inputTokens: number | null;
	outputTokens: number | null;
	totalTokens: number | null;
};

export type ModelErrorCode =
	| "cut"
	| "empty"
	| "blocked"
	| "timeout"
	| "network"
	| "auth"
	| "not_found"
	| "rate_limit"
	| "http_error"
	| "invalid_json";

export type ModelResult =
	| { ok: true; text: string; durationMs: number; usage: ModelUsage }
	/** `code` describes why the call failed or returned unusable output. */
	| {
			ok: false;
			message: string;
			code: ModelErrorCode;
			durationMs: number;
			usage?: ModelUsage;
			httpStatus?: number;
	  };

type Call = { url: string; headers: Record<string, string>; body: unknown };

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/** Reasoning models (GPT-5 and later, o-series) take only the default temperature. */
const fixedTemperature = (model: string) => /^(gpt-([5-9]|\d{2,})|o\d)/i.test(model);

function buildCall(rt: AiRuntime, req: ModelRequest): Call {
	const maxTokens = req.maxOutputTokens ?? rt.maxOutputTokens;
	const base = trimSlash(rt.baseUrl);

	switch (rt.provider) {
		case "claude":
			return {
				url: `${base}/messages`,
				headers: { "x-api-key": rt.apiKey, "anthropic-version": "2023-06-01" },
				body: {
					model: rt.model,
					max_tokens: maxTokens,
					temperature: rt.temperature,
					system: req.system,
					messages: [
						{
							role: "user",
							content: [
								...req.images.map((img) => ({
									type: "image",
									source: {
										type: "base64",
										media_type: img.mime,
										data: img.base64,
									},
								})),
								{ type: "text", text: req.text },
							],
						},
					],
				},
			};

		case "gemini":
			return {
				url: `${base}/models/${encodeURIComponent(rt.model)}:generateContent`,
				headers: { "x-goog-api-key": rt.apiKey },
				body: {
					systemInstruction: { parts: [{ text: req.system }] },
					contents: [
						{
							role: "user",
							parts: [
								...req.images.map((img) => ({
									inlineData: { mimeType: img.mime, data: img.base64 },
								})),
								{ text: req.text },
							],
						},
					],
					generationConfig: {
						temperature: rt.temperature,
						maxOutputTokens: maxTokens,
						...(req.json ? { responseMimeType: "application/json" } : {}),
					},
				},
			};

		case "openai":
		case "qwen": {
			const openai = rt.provider === "openai";
			return {
				url: `${base}/chat/completions`,
				headers: { Authorization: `Bearer ${rt.apiKey}` },
				body: {
					model: rt.model,
					messages: [
						{ role: "system", content: req.system },
						{
							role: "user",
							content: [
								{ type: "text", text: req.text },
								...req.images.map((img) => ({
									type: "image_url",
									image_url: { url: `data:${img.mime};base64,${img.base64}` },
								})),
							],
						},
					],
					...(openai
						? { max_completion_tokens: maxTokens }
						: { max_tokens: Math.min(maxTokens, 8192) }),
					...(openai && fixedTemperature(rt.model)
						? {}
						: { temperature: rt.temperature }),
					...(openai && req.json ? { response_format: { type: "json_object" } } : {}),
				},
			};
		}
	}
}

type Json = Record<string, unknown>;

const nonNegInt = (v: unknown): number | null => {
	const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
	return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

/** Normalised token usage reported by each provider, when present. */
function readUsage(provider: AiProvider, data: Json): ModelUsage {
	if (provider === "claude") {
		const u = (data.usage as Json | undefined) ?? {};
		const inputTokens = nonNegInt(u.input_tokens);
		const outputTokens = nonNegInt(u.output_tokens);
		const totalTokens =
			inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null;
		return { inputTokens, outputTokens, totalTokens };
	}
	if (provider === "gemini") {
		const u = (data.usageMetadata as Json | undefined) ?? {};
		const inputTokens = nonNegInt(u.promptTokenCount);
		const outputTokens = nonNegInt(u.candidatesTokenCount);
		const totalTokens =
			nonNegInt(u.totalTokenCount) ??
			(inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
		return { inputTokens, outputTokens, totalTokens };
	}
	const u = (data.usage as Json | undefined) ?? {};
	const inputTokens = nonNegInt(u.prompt_tokens);
	const outputTokens = nonNegInt(u.completion_tokens);
	const totalTokens =
		nonNegInt(u.total_tokens) ??
		(inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
	return { inputTokens, outputTokens, totalTokens };
}

/** The reply's text, or why there's none. */
function readReply(provider: AiProvider, data: Json, durationMs: number): ModelResult {
	const usage = readUsage(provider, data);
	const cut: ModelResult = {
		ok: false,
		code: "cut",
		durationMs,
		usage,
		message: "The reply was cut off. Raise the output limit in Settings › Custom design agent.",
	};
	const empty: ModelResult = {
		ok: false,
		code: "empty",
		durationMs,
		usage,
		message: "The model sent an empty reply.",
	};
	if (provider === "claude") {
		const content = (data.content as { type: string; text?: string }[] | undefined) ?? [];
		if (data.stop_reason === "max_tokens") return cut;
		const text = content
			.filter((c) => c.type === "text")
			.map((c) => c.text ?? "")
			.join("");
		return text ? { ok: true, text, durationMs, usage } : empty;
	}
	if (provider === "gemini") {
		const blocked = (data.promptFeedback as Json | undefined)?.blockReason;
		if (blocked)
			return {
				ok: false,
				code: "blocked",
				durationMs,
				usage,
				message: `Gemini refused the request (${String(blocked)}).`,
			};
		const candidate = (data.candidates as Json[] | undefined)?.[0];
		if (candidate?.finishReason === "MAX_TOKENS") return cut;
		const parts =
			((candidate?.content as Json | undefined)?.parts as { text?: string }[]) ?? [];
		const text = parts.map((p) => p.text ?? "").join("");
		return text ? { ok: true, text, durationMs, usage } : empty;
	}
	const choice = (data.choices as Json[] | undefined)?.[0];
	if (choice?.finish_reason === "length") return cut;
	const text = (choice?.message as Json | undefined)?.content;
	return typeof text === "string" && text ? { ok: true, text, durationMs, usage } : empty;
}

/** The provider's own error message, if it sent one. */
function errorDetail(data: unknown): string {
	if (!data || typeof data !== "object") return "";
	const err = (data as Json).error;
	if (typeof err === "string") return err;
	if (err && typeof err === "object" && typeof (err as Json).message === "string") {
		return (err as Json).message as string;
	}
	return typeof (data as Json).message === "string" ? ((data as Json).message as string) : "";
}

export async function callModel(rt: AiRuntime, req: ModelRequest): Promise<ModelResult> {
	const label = PROVIDER_INFO[rt.provider].label;
	const { url, headers, body } = buildCall(rt, req);
	const startedAt = Date.now();
	const elapsed = () => Math.max(0, Date.now() - startedAt);

	let res: Response;
	try {
		res = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(req.timeoutMs ?? 120_000),
			cache: "no-store",
		});
	} catch (e) {
		const timedOut = e instanceof Error && e.name === "TimeoutError";
		return {
			ok: false,
			code: timedOut ? "timeout" : "network",
			durationMs: elapsed(),
			message: timedOut
				? `${label} took too long to answer. Try again, or use fewer photos.`
				: `Couldn't reach ${label}. Check the server's internet connection and the API address.`,
		};
	}

	const data = (await res.json().catch(() => null)) as Json | null;
	const durationMs = elapsed();
	if (!res.ok) {
		const detail = errorDetail(data).slice(0, 300);
		const code: ModelErrorCode =
			res.status === 401 || res.status === 403
				? "auth"
				: res.status === 404
					? "not_found"
					: res.status === 429
						? "rate_limit"
						: "http_error";
		const why =
			code === "auth"
				? `${label} refused the API key. Check it in Settings › Custom design agent.`
				: code === "not_found"
					? `${label} doesn't know the model "${rt.model}". Check the model name in Settings › Custom design agent.`
					: code === "rate_limit"
						? `${label} is rate-limiting this key or its credit has run out. Try again shortly.`
						: `${label} returned an error (${res.status}).`;
		return {
			ok: false,
			code,
			durationMs,
			httpStatus: res.status,
			message: detail ? `${why} ${label} said: ${detail}` : why,
		};
	}
	if (!data) {
		return {
			ok: false,
			code: "invalid_json",
			durationMs,
			message: `${label} sent a reply that isn't JSON.`,
		};
	}
	return readReply(rt.provider, data, durationMs);
}

/** The first JSON object in a reply, ignoring code fences and text around it. */
export function extractJson(text: string): unknown {
	const unfenced = text.replace(/```(?:json)?/gi, "");
	const start = unfenced.indexOf("{");
	const end = unfenced.lastIndexOf("}");
	if (start === -1 || end <= start) return null;
	try {
		return JSON.parse(unfenced.slice(start, end + 1));
	} catch {
		return null;
	}
}
