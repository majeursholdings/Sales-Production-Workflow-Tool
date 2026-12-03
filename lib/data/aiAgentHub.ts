import dayjs from "dayjs";
import { lagosToday } from "@/lib/aiAgentLimit";
import { isAiProvider } from "@/lib/aiProviders";
import type {
	AgentAsset,
	AgentHubData,
	AgentRunRecord,
	AgentRunRequest,
	LinkedCostRequest,
} from "@/lib/aiAgentHub";
import type { DesignResult } from "@/lib/customDesign";
import { getAiSettingsView } from "@/lib/data/aiSettings";
import { getCompanyConfig } from "@/lib/data/companySettings";
import {
	PROJECT_MEDIA_BUCKET,
	objectPathFromUrl,
	resolvePhotoType,
	storageUrlFor,
} from "@/lib/storage";
import { createAdminClient } from "@/utils/supabase/admin";

type Num = number | string;

type RunRow = {
	id: string;
	created_at: string;
	actor_id: string | null;
	actor_name: string;
	provider: string;
	model: string;
	temperature: Num | null;
	max_output_tokens: number | null;
	threshold_used: number;
	status: "succeeded" | "failed";
	error_code: string | null;
	error_message: string | null;
	duration_ms: number;
	input_tokens: number | null;
	output_tokens: number | null;
	total_tokens: number | null;
	scope: "new" | "addition";
	target_id: string | null;
	target_name: string | null;
	description: string;
	size: string;
	quantity: number;
	images: { src: string; alt: string }[] | null;
	photo_count: number;
	title: string;
	category: string;
	parts_count: number;
	material_parts_count: number;
	matched_parts_count: number;
	missing_parts_count: number;
	low_confidence_count: number;
	avg_confidence: Num | null;
	ready_for_quote: boolean;
	estimated_cost: Num | null;
	estimated_price: Num | null;
	result: DesignResult | null;
	cost_request_id: string | null;
};

type CostRequestSummaryRow = {
	id: string;
	title: string;
	status: "open" | "approved" | "declined";
	quote_number: string;
	client_name: string;
	approved_cost: Num | null;
	resolved_at: string | null;
	cost_request_images: { src: string; alt: string }[];
	cost_request_parts: { resolution: string | null; add_to_inventory: boolean }[];
};

const toNum = (v: Num | null | undefined): number | null => {
	if (v === null || v === undefined) return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

/**
 * Loads everything for the Admin AI Agent hub: run history, linked procurement
 * outcomes, uploaded photo assets (from storage + runs + cost requests), and
 * current provider/rules config. Callers must verify admin access first.
 */
export async function getAiAgentHubData(): Promise<AgentHubData> {
	const admin = createAdminClient();

	const [runsRes, requestsRes, storageRes, settings, company, runRequestsRes] = await Promise.all(
		[
			admin
				.from("ai_agent_runs")
				.select(
					`id, created_at, actor_id, actor_name, provider, model, temperature, max_output_tokens,
				threshold_used, status, error_code, error_message, duration_ms, input_tokens,
				output_tokens, total_tokens, scope, target_id, target_name, description, size,
				quantity, images, photo_count, title, category, parts_count, material_parts_count,
				matched_parts_count, missing_parts_count, low_confidence_count, avg_confidence,
				ready_for_quote, estimated_cost, estimated_price, result, cost_request_id`,
				)
				.order("created_at", { ascending: false })
				.limit(500),
			admin
				.from("cost_requests")
				.select(
					`id, title, status, quote_number, client_name, approved_cost, resolved_at,
				cost_request_images(src, alt),
				cost_request_parts(resolution, add_to_inventory)`,
				)
				.order("requested_at", { ascending: false })
				.limit(500),
			admin.storage.from(PROJECT_MEDIA_BUCKET).list("cost-requests", {
				limit: 1000,
				sortBy: { column: "created_at", order: "desc" },
			}),
			getAiSettingsView(),
			getCompanyConfig(),
			admin
				.from("ai_agent_run_requests")
				.select("id, user_name, day, extra_runs, note, requested_at")
				.eq("status", "pending")
				.order("requested_at", { ascending: false })
				.limit(50),
		],
	);

	if (runsRes.error) {
		throw new Error(`Couldn't load AI agent runs: ${runsRes.error.message}`);
	}
	if (requestsRes.error) {
		throw new Error(`Couldn't load linked cost requests: ${requestsRes.error.message}`);
	}
	if (runRequestsRes.error) {
		console.error("Couldn't load AI agent run requests:", runRequestsRes.error.message);
	}
	const runRequests: AgentRunRequest[] = (runRequestsRes.data ?? []).map((r) => ({
		id: r.id as string,
		userName: r.user_name as string,
		day: r.day as string,
		extraRuns: Number(r.extra_runs),
		note: r.note as string,
		requestedAt: r.requested_at as string,
	}));

	if (storageRes.error) {
		console.error("Couldn't list cost-request storage assets:", storageRes.error.message);
	}

	const requestRows = (requestsRes.data ?? []) as unknown as CostRequestSummaryRow[];
	const requestsById = new Map<string, LinkedCostRequest>();
	const requestsByUrl = new Map<
		string,
		{
			id: string;
			title: string;
			status: "open" | "approved" | "declined";
			quoteNumber: string;
			alt: string;
		}[]
	>();

	for (const cr of requestRows) {
		const resolutions = { kept: 0, dropped: 0, substituted: 0, oneOff: 0, addedToInventory: 0 };
		for (const p of cr.cost_request_parts ?? []) {
			if (p.resolution === "keep") resolutions.kept++;
			else if (p.resolution === "drop") resolutions.dropped++;
			else if (p.resolution === "sub") resolutions.substituted++;
			else if (p.resolution === "oneOff") {
				resolutions.oneOff++;
				if (p.add_to_inventory) resolutions.addedToInventory++;
			}
		}
		requestsById.set(cr.id, {
			id: cr.id,
			status: cr.status,
			quoteNumber: cr.quote_number,
			clientName: cr.client_name,
			approvedCost: toNum(cr.approved_cost),
			resolvedAt: cr.resolved_at,
			resolutions,
		});

		for (const img of cr.cost_request_images ?? []) {
			const list = requestsByUrl.get(img.src) ?? [];
			if (!list.some((x) => x.id === cr.id)) {
				list.push({
					id: cr.id,
					title: cr.title,
					status: cr.status,
					quoteNumber: cr.quote_number,
					alt: img.alt,
				});
			}
			requestsByUrl.set(img.src, list);
		}
	}

	const runRows = (runsRes.data ?? []) as unknown as RunRow[];
	const runsByUrl = new Map<
		string,
		{
			id: string;
			title: string;
			status: "succeeded" | "failed";
			provider: AgentRunRecord["provider"];
			createdAt: string;
			actorName: string;
			alt: string;
		}[]
	>();

	const runs: AgentRunRecord[] = runRows.map((row) => {
		const provider = isAiProvider(row.provider) ? row.provider : "claude";
		const images = Array.isArray(row.images)
			? row.images.filter(
					(i): i is { src: string; alt: string } =>
						!!i && typeof i.src === "string" && i.src.length > 0,
				)
			: [];

		for (const img of images) {
			const list = runsByUrl.get(img.src) ?? [];
			if (!list.some((x) => x.id === row.id)) {
				list.push({
					id: row.id,
					title:
						row.title ||
						(row.target_name ? `Addition to ${row.target_name}` : "Custom design"),
					status: row.status,
					provider,
					createdAt: row.created_at,
					actorName: row.actor_name,
					alt: img.alt,
				});
			}
			runsByUrl.set(img.src, list);
		}

		return {
			id: row.id,
			createdAt: row.created_at,
			actorId: row.actor_id,
			actorName: row.actor_name,
			provider,
			model: row.model,
			temperature: toNum(row.temperature),
			maxOutputTokens: row.max_output_tokens,
			thresholdUsed: row.threshold_used,
			status: row.status,
			errorCode: row.error_code,
			errorMessage: row.error_message,
			durationMs: row.duration_ms,
			inputTokens: row.input_tokens,
			outputTokens: row.output_tokens,
			totalTokens: row.total_tokens,
			scope: row.scope,
			targetId: row.target_id,
			targetName: row.target_name,
			description: row.description,
			size: row.size,
			quantity: row.quantity,
			images,
			photoCount: row.photo_count,
			title: row.title,
			category: row.category,
			partsCount: row.parts_count,
			materialPartsCount: row.material_parts_count,
			matchedPartsCount: row.matched_parts_count,
			missingPartsCount: row.missing_parts_count,
			lowConfidenceCount: row.low_confidence_count,
			avgConfidence: toNum(row.avg_confidence),
			readyForQuote: row.ready_for_quote,
			estimatedCost: toNum(row.estimated_cost),
			estimatedPrice: toNum(row.estimated_price),
			result: row.result ?? null,
			costRequestId: row.cost_request_id,
			costRequest: row.cost_request_id
				? (requestsById.get(row.cost_request_id) ?? null)
				: null,
		};
	});

	// Build unified asset list from Storage objects + any referenced URLs
	const assetMap = new Map<string, AgentAsset>();

	for (const file of storageRes.data ?? []) {
		if (!file.name || file.name === ".emptyFolderPlaceholder") continue;
		const objectPath = `cost-requests/${file.name}`;
		const url = storageUrlFor(objectPath);
		const meta = (file.metadata ?? {}) as Record<string, unknown>;
		const sizeBytes = typeof meta.size === "number" ? meta.size : null;
		const mimeType =
			typeof meta.mimetype === "string" && meta.mimetype
				? meta.mimetype
				: (resolvePhotoType({ name: file.name, type: "" })?.mime ?? "image/jpeg");

		const linkedRuns = runsByUrl.get(url) ?? [];
		const linkedRequests = requestsByUrl.get(url) ?? [];
		const usage =
			linkedRuns.length > 0
				? "linked"
				: linkedRequests.length > 0
					? "request_only"
					: "unused";

		assetMap.set(url, {
			objectPath,
			url,
			fileName: file.name,
			mimeType,
			sizeBytes,
			createdAt: file.created_at ?? null,
			usage,
			alt: linkedRuns[0]?.alt || linkedRequests[0]?.alt || file.name,
			runs: linkedRuns.map((r) => ({
				id: r.id,
				title: r.title,
				status: r.status,
				provider: r.provider,
				createdAt: r.createdAt,
				actorName: r.actorName,
			})),
			costRequests: linkedRequests.map((cr) => ({
				id: cr.id,
				title: cr.title,
				status: cr.status,
				quoteNumber: cr.quoteNumber,
			})),
		});
	}

	// Include any URLs referenced in runs or cost requests that weren't in the first page of storage listing
	for (const url of new Set([...runsByUrl.keys(), ...requestsByUrl.keys()])) {
		if (assetMap.has(url)) continue;
		const objectPath = objectPathFromUrl(url);
		if (!objectPath) continue;
		const fileName = objectPath.split("/")[1] ?? objectPath;
		const linkedRuns = runsByUrl.get(url) ?? [];
		const linkedRequests = requestsByUrl.get(url) ?? [];
		assetMap.set(url, {
			objectPath,
			url,
			fileName,
			mimeType: resolvePhotoType({ name: fileName, type: "" })?.mime ?? "image/jpeg",
			sizeBytes: null,
			createdAt: linkedRuns[0]?.createdAt ?? null,
			usage: linkedRuns.length > 0 ? "linked" : "request_only",
			alt: linkedRuns[0]?.alt || linkedRequests[0]?.alt || fileName,
			runs: linkedRuns.map((r) => ({
				id: r.id,
				title: r.title,
				status: r.status,
				provider: r.provider,
				createdAt: r.createdAt,
				actorName: r.actorName,
			})),
			costRequests: linkedRequests.map((cr) => ({
				id: cr.id,
				title: cr.title,
				status: cr.status,
				quoteNumber: cr.quoteNumber,
			})),
		});
	}

	const assets = [...assetMap.values()].sort((a, b) =>
		(b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
	);

	return {
		runs,
		runRequests,
		today: lagosToday(),
		assets,
		settings,
		rules: company.agent,
		now: dayjs().toISOString(),
	};
}
