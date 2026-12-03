import dayjs from "dayjs";
import type { AiProvider, AiSettingsView } from "@/lib/aiProviders";
import type { AgentRules } from "@/lib/companySettings";
import type { DesignResult, DesignScope } from "@/lib/customDesign";

export type AgentRunStatus = "succeeded" | "failed";
export type AgentRangeKey = "7d" | "30d" | "90d" | "all";
export type AgentHubTab = "performance" | "history" | "assets";
export type AgentAssetUsage = "linked" | "request_only" | "unused";

export type LinkedCostRequest = {
	id: string;
	status: "open" | "approved" | "declined";
	quoteNumber: string;
	clientName: string;
	approvedCost: number | null;
	resolvedAt: string | null;
	resolutions: {
		kept: number;
		dropped: number;
		substituted: number;
		oneOff: number;
		addedToInventory: number;
	};
};

export type AgentRunRecord = {
	id: string;
	createdAt: string;
	actorId: string | null;
	actorName: string;
	provider: AiProvider;
	model: string;
	temperature: number | null;
	maxOutputTokens: number | null;
	thresholdUsed: number;
	status: AgentRunStatus;
	errorCode: string | null;
	errorMessage: string | null;
	durationMs: number;
	inputTokens: number | null;
	outputTokens: number | null;
	totalTokens: number | null;
	scope: DesignScope;
	targetId: string | null;
	targetName: string | null;
	description: string;
	size: string;
	quantity: number;
	images: { src: string; alt: string }[];
	photoCount: number;
	title: string;
	category: string;
	partsCount: number;
	materialPartsCount: number;
	matchedPartsCount: number;
	missingPartsCount: number;
	lowConfidenceCount: number;
	avgConfidence: number | null;
	readyForQuote: boolean;
	estimatedCost: number | null;
	estimatedPrice: number | null;
	result: DesignResult | null;
	costRequestId: string | null;
	costRequest: LinkedCostRequest | null;
};

export type AgentAsset = {
	objectPath: string;
	url: string;
	fileName: string;
	mimeType: string;
	sizeBytes: number | null;
	createdAt: string | null;
	usage: AgentAssetUsage;
	alt: string;
	runs: {
		id: string;
		title: string;
		status: AgentRunStatus;
		provider: AiProvider;
		createdAt: string;
		actorName: string;
	}[];
	costRequests: {
		id: string;
		title: string;
		status: "open" | "approved" | "declined";
		quoteNumber: string;
	}[];
};

/** Someone at their daily run limit asking the MD or GM for more. */
export type AgentRunRequest = {
	id: string;
	userName: string;
	/** The Lagos day the extra runs are for (YYYY-MM-DD). */
	day: string;
	extraRuns: number;
	note: string;
	requestedAt: string;
};

export type AgentHubData = {
	runs: AgentRunRecord[];
	/** Pending requests for more runs, newest first. */
	runRequests: AgentRunRequest[];
	/** Today's date in Lagos (YYYY-MM-DD), the day run limits count in. */
	today: string;
	assets: AgentAsset[];
	settings: AiSettingsView;
	rules: AgentRules;
	/** Server timestamp so period filters stay deterministic across SSR and hydration. */
	now: string;
};

export type RunBucket = {
	key: string;
	label: string;
	full: string;
	succeeded: number;
	failed: number;
	total: number;
	avgDurationMs: number;
	avgConfidence: number | null;
};

export type ProviderModelStat = {
	key: string;
	provider: AiProvider;
	model: string;
	runs: number;
	succeeded: number;
	failed: number;
	successRate: number;
	avgDurationMs: number;
	avgConfidence: number | null;
	matchRate: number | null;
	avgTokens: number | null;
	sentToProcurement: number;
	approvedCount: number;
};

export type MissingPartStat = {
	name: string;
	count: number;
	lastSeenAt: string;
	sampleRunId: string;
};

export type ActorUsageStat = {
	actorName: string;
	runs: number;
	succeeded: number;
	sentToProcurement: number;
	avgConfidence: number | null;
};

export type ErrorBreakdownStat = {
	code: string;
	label: string;
	count: number;
};

export type AgentPerformanceSummary = {
	totalRuns: number;
	succeededRuns: number;
	failedRuns: number;
	successRate: number | null;
	avgDurationMs: number | null;
	medianDurationMs: number | null;
	p95DurationMs: number | null;
	totalInputTokens: number;
	totalOutputTokens: number;
	totalTokens: number;
	runsWithTokens: number;
	avgTokensPerRun: number | null;
	totalPhotos: number;
	totalMaterialParts: number;
	totalMatchedParts: number;
	totalMissingParts: number;
	matchRate: number | null;
	avgConfidence: number | null;
	readyForQuoteCount: number;
	readyRate: number | null;
	sentToProcurementCount: number;
	approvedCount: number;
	declinedCount: number;
	openCount: number;
	avgCostDeltaPercent: number | null;
	resolutions: {
		kept: number;
		dropped: number;
		substituted: number;
		oneOff: number;
		addedToInventory: number;
	};
	grain: "day" | "week";
	buckets: RunBucket[];
	byProviderModel: ProviderModelStat[];
	topMissingParts: MissingPartStat[];
	byActor: ActorUsageStat[];
	errorBreakdown: ErrorBreakdownStat[];
};

// ─── Formatting ──────────────────────────────────────────────────────────────

export function formatDuration(ms: number | null | undefined): string {
	if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
	if (ms < 1000) return `${Math.round(ms)} ms`;
	const sec = ms / 1000;
	if (sec < 60) return `${sec.toFixed(1)}s`;
	const mins = Math.floor(sec / 60);
	const rem = Math.round(sec % 60);
	return `${mins}m ${rem}s`;
}

export function formatTokens(n: number | null | undefined): string {
	if (n === null || n === undefined || !Number.isFinite(n)) return "—";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
	if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
	return String(Math.round(n));
}

export function formatBytes(bytes: number | null | undefined): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const ERROR_LABELS: Record<string, string> = {
	cut: "Reply cut off (max tokens)",
	empty: "Empty model reply",
	blocked: "Refused by safety filter",
	timeout: "Request timed out",
	network: "Network / reachability error",
	auth: "API key rejected",
	not_found: "Model not found",
	rate_limit: "Rate limit or billing quota",
	http_error: "Provider HTTP error",
	invalid_json: "Non-JSON provider reply",
	parse_error: "Unreadable parts JSON",
	no_parts: "No parts identified",
	image_error: "Photo unreadable",
};

export function errorCodeLabel(code: string | null | undefined): string {
	if (!code) return "Error";
	return ERROR_LABELS[code] ?? code.replace(/_/g, " ");
}

// ─── Filtering & analytics ───────────────────────────────────────────────────

export function filterRunsByRangeAndProvider(
	runs: AgentRunRecord[],
	range: AgentRangeKey,
	provider: AiProvider | "all",
	nowIso: string,
): AgentRunRecord[] {
	const cutoff =
		range === "7d"
			? dayjs(nowIso).subtract(7, "day")
			: range === "30d"
				? dayjs(nowIso).subtract(30, "day")
				: range === "90d"
					? dayjs(nowIso).subtract(90, "day")
					: null;

	return runs.filter((run) => {
		if (provider !== "all" && run.provider !== provider) return false;
		if (cutoff && dayjs(run.createdAt).isBefore(cutoff)) return false;
		return true;
	});
}

function percentile(sorted: number[], p: number): number | null {
	if (sorted.length === 0) return null;
	const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return sorted[idx];
}

function buildBuckets(
	runs: AgentRunRecord[],
	range: AgentRangeKey,
	nowIso: string,
): {
	grain: "day" | "week";
	buckets: RunBucket[];
} {
	const now = dayjs(nowIso);
	const grain: "day" | "week" = range === "7d" || range === "30d" ? "day" : "week";
	const count = range === "7d" ? 7 : range === "30d" ? 30 : 12;

	const startUnit = grain === "day" ? "day" : "week";
	const slots: {
		key: string;
		label: string;
		full: string;
		start: dayjs.Dayjs;
		end: dayjs.Dayjs;
	}[] = [];

	for (let i = count - 1; i >= 0; i--) {
		const start = now.startOf(startUnit).subtract(i, startUnit);
		const end = start.add(1, startUnit);
		slots.push({
			key: start.format("YYYY-MM-DD"),
			label: grain === "day" ? start.format("D MMM") : start.format("D MMM"),
			full:
				grain === "day"
					? start.format("ddd, D MMM YYYY")
					: `Week of ${start.format("D MMM YYYY")}`,
			start,
			end,
		});
	}

	const buckets: RunBucket[] = slots.map((slot) => {
		const inSlot = runs.filter((r) => {
			const t = dayjs(r.createdAt);
			return !t.isBefore(slot.start) && t.isBefore(slot.end);
		});
		const succeeded = inSlot.filter((r) => r.status === "succeeded").length;
		const failed = inSlot.length - succeeded;
		const avgDurationMs = inSlot.length
			? Math.round(inSlot.reduce((s, r) => s + r.durationMs, 0) / inSlot.length)
			: 0;
		const confRuns = inSlot.filter((r) => r.avgConfidence !== null);
		const avgConfidence = confRuns.length
			? Math.round(
					(confRuns.reduce((s, r) => s + (r.avgConfidence ?? 0), 0) / confRuns.length) *
						10,
				) / 10
			: null;

		return {
			key: slot.key,
			label: slot.label,
			full: slot.full,
			succeeded,
			failed,
			total: inSlot.length,
			avgDurationMs,
			avgConfidence,
		};
	});

	return { grain, buckets };
}

export function computePerformance(
	runs: AgentRunRecord[],
	range: AgentRangeKey,
	nowIso: string,
): AgentPerformanceSummary {
	const totalRuns = runs.length;
	const succeeded = runs.filter((r) => r.status === "succeeded");
	const failed = runs.filter((r) => r.status === "failed");
	const succeededRuns = succeeded.length;
	const failedRuns = failed.length;
	const successRate = totalRuns > 0 ? Math.round((succeededRuns / totalRuns) * 1000) / 10 : null;

	const durations = runs.map((r) => r.durationMs).sort((a, b) => a - b);
	const avgDurationMs =
		durations.length > 0
			? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length)
			: null;
	const medianDurationMs = percentile(durations, 50);
	const p95DurationMs = percentile(durations, 95);

	let totalInputTokens = 0;
	let totalOutputTokens = 0;
	let totalTokens = 0;
	let runsWithTokens = 0;
	for (const r of runs) {
		if (r.totalTokens !== null) {
			totalTokens += r.totalTokens;
			runsWithTokens++;
		}
		if (r.inputTokens !== null) totalInputTokens += r.inputTokens;
		if (r.outputTokens !== null) totalOutputTokens += r.outputTokens;
	}
	const avgTokensPerRun = runsWithTokens > 0 ? Math.round(totalTokens / runsWithTokens) : null;
	const totalPhotos = runs.reduce((s, r) => s + r.photoCount, 0);

	const totalMaterialParts = succeeded.reduce((s, r) => s + r.materialPartsCount, 0);
	const totalMatchedParts = succeeded.reduce((s, r) => s + r.matchedPartsCount, 0);
	const totalMissingParts = succeeded.reduce((s, r) => s + r.missingPartsCount, 0);
	const matchRate =
		totalMaterialParts > 0
			? Math.round((totalMatchedParts / totalMaterialParts) * 1000) / 10
			: null;

	const withConf = succeeded.filter((r) => r.avgConfidence !== null);
	const avgConfidence =
		withConf.length > 0
			? Math.round(
					(withConf.reduce((s, r) => s + (r.avgConfidence ?? 0), 0) / withConf.length) *
						10,
				) / 10
			: null;

	const readyForQuoteCount = succeeded.filter((r) => r.readyForQuote).length;
	const readyRate =
		succeededRuns > 0 ? Math.round((readyForQuoteCount / succeededRuns) * 1000) / 10 : null;

	let sentToProcurementCount = 0;
	let approvedCount = 0;
	let declinedCount = 0;
	let openCount = 0;
	const costDeltas: number[] = [];
	const resolutions = { kept: 0, dropped: 0, substituted: 0, oneOff: 0, addedToInventory: 0 };

	for (const r of runs) {
		if (!r.costRequest) continue;
		sentToProcurementCount++;
		if (r.costRequest.status === "approved") approvedCount++;
		else if (r.costRequest.status === "declined") declinedCount++;
		else openCount++;

		resolutions.kept += r.costRequest.resolutions.kept;
		resolutions.dropped += r.costRequest.resolutions.dropped;
		resolutions.substituted += r.costRequest.resolutions.substituted;
		resolutions.oneOff += r.costRequest.resolutions.oneOff;
		resolutions.addedToInventory += r.costRequest.resolutions.addedToInventory;

		if (
			r.costRequest.status === "approved" &&
			r.costRequest.approvedCost !== null &&
			r.estimatedCost !== null &&
			r.estimatedCost > 0
		) {
			const pct = ((r.costRequest.approvedCost - r.estimatedCost) / r.estimatedCost) * 100;
			costDeltas.push(pct);
		}
	}
	const avgCostDeltaPercent =
		costDeltas.length > 0
			? Math.round((costDeltas.reduce((s, v) => s + v, 0) / costDeltas.length) * 10) / 10
			: null;

	// Provider + model breakdown
	const pmMap = new Map<string, AgentRunRecord[]>();
	for (const r of runs) {
		const key = `${r.provider}::${r.model}`;
		const list = pmMap.get(key) ?? [];
		list.push(r);
		pmMap.set(key, list);
	}
	const byProviderModel: ProviderModelStat[] = [...pmMap.entries()]
		.map(([key, group]) => {
			const ok = group.filter((r) => r.status === "succeeded");
			const mat = ok.reduce((s, r) => s + r.materialPartsCount, 0);
			const matched = ok.reduce((s, r) => s + r.matchedPartsCount, 0);
			const conf = ok.filter((r) => r.avgConfidence !== null);
			const toks = group.filter((r) => r.totalTokens !== null);
			return {
				key,
				provider: group[0].provider,
				model: group[0].model,
				runs: group.length,
				succeeded: ok.length,
				failed: group.length - ok.length,
				successRate: Math.round((ok.length / group.length) * 1000) / 10,
				avgDurationMs: Math.round(
					group.reduce((s, r) => s + r.durationMs, 0) / group.length,
				),
				avgConfidence: conf.length
					? Math.round(
							(conf.reduce((s, r) => s + (r.avgConfidence ?? 0), 0) / conf.length) *
								10,
						) / 10
					: null,
				matchRate: mat > 0 ? Math.round((matched / mat) * 1000) / 10 : null,
				avgTokens: toks.length
					? Math.round(toks.reduce((s, r) => s + (r.totalTokens ?? 0), 0) / toks.length)
					: null,
				sentToProcurement: group.filter((r) => !!r.costRequestId).length,
				approvedCount: group.filter((r) => r.costRequest?.status === "approved").length,
			};
		})
		.sort((a, b) => b.runs - a.runs);

	// Top unmatched parts (inventory gaps)
	const missingMap = new Map<
		string,
		{ name: string; count: number; lastSeenAt: string; sampleRunId: string }
	>();
	for (const r of succeeded) {
		const parts = r.result?.parts ?? [];
		for (const p of parts) {
			if (p.kind !== "missing") continue;
			const key = p.name.trim().toLowerCase();
			if (!key) continue;
			const cur = missingMap.get(key);
			if (!cur) {
				missingMap.set(key, {
					name: p.name.trim(),
					count: 1,
					lastSeenAt: r.createdAt,
					sampleRunId: r.id,
				});
			} else {
				cur.count += 1;
				if (r.createdAt > cur.lastSeenAt) {
					cur.lastSeenAt = r.createdAt;
					cur.sampleRunId = r.id;
				}
			}
		}
	}
	const topMissingParts = [...missingMap.values()]
		.sort((a, b) => b.count - a.count || b.lastSeenAt.localeCompare(a.lastSeenAt))
		.slice(0, 8);

	// Staff usage breakdown
	const actorMap = new Map<string, AgentRunRecord[]>();
	for (const r of runs) {
		const label = r.actorName.trim() || "Unknown user";
		const list = actorMap.get(label) ?? [];
		list.push(r);
		actorMap.set(label, list);
	}
	const byActor: ActorUsageStat[] = [...actorMap.entries()]
		.map(([actorName, group]) => {
			const ok = group.filter((r) => r.status === "succeeded");
			const conf = ok.filter((r) => r.avgConfidence !== null);
			return {
				actorName,
				runs: group.length,
				succeeded: ok.length,
				sentToProcurement: group.filter((r) => !!r.costRequestId).length,
				avgConfidence: conf.length
					? Math.round(
							(conf.reduce((s, r) => s + (r.avgConfidence ?? 0), 0) / conf.length) *
								10,
						) / 10
					: null,
			};
		})
		.sort((a, b) => b.runs - a.runs)
		.slice(0, 8);

	// Error breakdown
	const errMap = new Map<string, number>();
	for (const r of failed) {
		const code = r.errorCode || "unknown";
		errMap.set(code, (errMap.get(code) ?? 0) + 1);
	}
	const errorBreakdown: ErrorBreakdownStat[] = [...errMap.entries()]
		.map(([code, count]) => ({ code, label: errorCodeLabel(code), count }))
		.sort((a, b) => b.count - a.count);

	const { grain, buckets } = buildBuckets(runs, range, nowIso);

	return {
		totalRuns,
		succeededRuns,
		failedRuns,
		successRate,
		avgDurationMs,
		medianDurationMs,
		p95DurationMs,
		totalInputTokens,
		totalOutputTokens,
		totalTokens,
		runsWithTokens,
		avgTokensPerRun,
		totalPhotos,
		totalMaterialParts,
		totalMatchedParts,
		totalMissingParts,
		matchRate,
		avgConfidence,
		readyForQuoteCount,
		readyRate,
		sentToProcurementCount,
		approvedCount,
		declinedCount,
		openCount,
		avgCostDeltaPercent,
		resolutions,
		grain,
		buckets,
		byProviderModel,
		topMissingParts,
		byActor,
		errorBreakdown,
	};
}

/** Nice Y-axis top and 4 ticks for integer counts. */
export function niceCountAxis(maxValue: number): { top: number; values: number[] } {
	const raw = Math.max(4, maxValue);
	const step = Math.ceil(raw / 4);
	const top = step * 4;
	return { top, values: [step, step * 2, step * 3, top] };
}
