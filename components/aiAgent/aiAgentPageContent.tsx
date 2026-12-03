"use client";

import { useMemo, useState } from "react";
import { Settings, Sparkles } from "lucide-react";
import { Badge } from "@/components/common/badge";
import { LinkButton } from "@/components/common/buttons";
import OverviewCards, { type OverviewItem } from "@/components/common/overViewCard";
import { SegmentedControl } from "@/components/common/segmented-control";
import PageTitle from "@/components/layout/pageTitle";
import {
	computePerformance,
	filterRunsByRangeAndProvider,
	formatBytes,
	formatDuration,
	formatTokens,
	type AgentHubData,
	type AgentHubTab,
	type AgentRangeKey,
} from "@/lib/aiAgentHub";
import { AI_PROVIDERS, PROVIDER_INFO, modelLabel, type AiProvider } from "@/lib/aiProviders";
import { aiAgentTitle } from "./aiAgentTitle";
import AssetsTab from "./assetsTab";
import HistoryTab from "./historyTab";
import PerformanceTab from "./performanceTab";
import RunDetailDrawer from "./runDetailDrawer";
import RunRequestsCard from "./runRequestsCard";

const RANGE_OPTIONS: { value: AgentRangeKey; label: string }[] = [
	{ value: "7d", label: "7 days" },
	{ value: "30d", label: "30 days" },
	{ value: "90d", label: "90 days" },
	{ value: "all", label: "All time" },
];

export default function AiAgentPageContent({
	data,
	initialTab = "performance",
}: {
	data: AgentHubData;
	initialTab?: AgentHubTab;
}) {
	const [prevInitialTab, setPrevInitialTab] = useState(initialTab);
	const [tab, setTab] = useState<AgentHubTab>(initialTab);
	if (initialTab !== prevInitialTab) {
		setPrevInitialTab(initialTab);
		setTab(initialTab);
	}
	const [range, setRange] = useState<AgentRangeKey>("30d");
	const [provider, setProvider] = useState<AiProvider | "all">("all");
	const [prevAssets, setPrevAssets] = useState(data.assets);
	const [assets, setAssets] = useState(data.assets);
	if (data.assets !== prevAssets) {
		setPrevAssets(data.assets);
		setAssets(data.assets);
	}
	const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

	const filteredRuns = useMemo(
		() => filterRunsByRangeAndProvider(data.runs, range, provider, data.now),
		[data.runs, range, provider, data.now],
	);

	const perf = useMemo(
		() => computePerformance(filteredRuns, range, data.now),
		[filteredRuns, range, data.now],
	);

	const selectedRun = useMemo(
		() => (selectedRunId ? (data.runs.find((r) => r.id === selectedRunId) ?? null) : null),
		[data.runs, selectedRunId],
	);

	const totalStorageBytes = useMemo(
		() => assets.reduce((sum, a) => sum + (a.sizeBytes ?? 0), 0),
		[assets],
	);

	const activeProvider = data.settings.providers.find(
		(p) => p.provider === data.settings.defaultProvider,
	)!;
	const agentReady = activeProvider.hasKey && data.settings.canStoreKeys;

	const overviewItems: OverviewItem[] = [
		{
			label: "Agent runs",
			value: perf.totalRuns,
			note:
				perf.totalRuns > 0
					? `${perf.successRate}% succeeded · ${perf.failedRuns} failed`
					: "No runs in period",
			tone: perf.failedRuns > 0 && (perf.successRate ?? 100) < 85 ? "warning" : undefined,
		},
		{
			label: "Avg confidence",
			value: perf.avgConfidence !== null ? `${perf.avgConfidence}%` : "—",
			note:
				perf.succeededRuns > 0
					? `${perf.readyForQuoteCount} of ${perf.succeededRuns} ready · bar ${data.rules.threshold}%`
					: `Threshold set to ${data.rules.threshold}%`,
			tone:
				perf.avgConfidence !== null && perf.avgConfidence < data.rules.threshold
					? "warning"
					: undefined,
		},
		{
			label: "Inventory match rate",
			value: perf.matchRate !== null ? `${perf.matchRate}%` : "—",
			note:
				perf.totalMaterialParts > 0
					? `${perf.totalMatchedParts}/${perf.totalMaterialParts} parts matched`
					: "No parts matched yet",
		},
		{
			label: "Response time",
			value: formatDuration(perf.avgDurationMs),
			note:
				perf.medianDurationMs !== null
					? `Median ${formatDuration(perf.medianDurationMs)} · p95 ${formatDuration(perf.p95DurationMs)}`
					: "Average per run",
		},
		{
			label: "Assets & tokens",
			value: `${assets.length} photo${assets.length === 1 ? "" : "s"}`,
			note: `${formatBytes(totalStorageBytes)} · ${
				perf.runsWithTokens > 0 ? `${formatTokens(perf.totalTokens)} tokens` : "0 tokens"
			}`,
		},
	];

	return (
		<>
			<PageTitle
				{...aiAgentTitle}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<Badge variant={agentReady ? "success" : "warning"}>
							{agentReady
								? `${PROVIDER_INFO[activeProvider.provider].label} · ${modelLabel(activeProvider.provider, activeProvider.model)}`
								: "API key not set"}
						</Badge>
						<LinkButton href="/furniture-types/custom-design" size="sm">
							<Sparkles aria-hidden="true" className="size-4" />
							Run agent
						</LinkButton>
						<LinkButton href="/settings/agent" variant="primary" size="sm">
							<Settings aria-hidden="true" className="size-4" />
							Configure agent
						</LinkButton>
					</div>
				}
			/>

			<RunRequestsCard requests={data.runRequests} today={data.today} />

			{/* Unified filter & view bar */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<SegmentedControl<AgentHubTab>
					label="AI agent sections"
					value={tab}
					onChange={setTab}
					options={[
						{ value: "performance", label: "Performance" },
						{ value: "history", label: `Result history (${filteredRuns.length})` },
						{ value: "assets", label: `Assets (${assets.length})` },
					]}
				/>

				{tab !== "assets" && (
					<div className="flex flex-wrap items-center gap-2">
						<SegmentedControl<AgentRangeKey>
							label="Time range"
							value={range}
							onChange={setRange}
							options={RANGE_OPTIONS}
						/>
						<label className="flex items-center">
							<span className="sr-only">Filter by AI provider</span>
							<select
								value={provider}
								onChange={(e) => setProvider(e.target.value as AiProvider | "all")}
								className="h-9 rounded-md border border-line-control bg-surface px-2.5 text-body text-fg"
							>
								<option value="all">All providers</option>
								{AI_PROVIDERS.map((p) => (
									<option key={p} value={p}>
										{PROVIDER_INFO[p].label}
									</option>
								))}
							</select>
						</label>
					</div>
				)}
			</div>

			{/* Persistent KPI strip */}
			<OverviewCards items={overviewItems} aria-label="AI agent overview metrics" />

			{/* Active view */}
			{tab === "performance" && (
				<PerformanceTab
					perf={perf}
					recentRuns={filteredRuns}
					settings={data.settings}
					rules={data.rules}
					onOpenRun={setSelectedRunId}
					onViewAllHistory={() => setTab("history")}
				/>
			)}

			{tab === "history" && <HistoryTab runs={filteredRuns} onOpenRun={setSelectedRunId} />}

			{tab === "assets" && (
				<AssetsTab
					assets={assets}
					onAssetDeleted={(objectPath) =>
						setAssets((prev) => prev.filter((a) => a.objectPath !== objectPath))
					}
					onOpenRun={setSelectedRunId}
				/>
			)}

			{selectedRun && (
				<RunDetailDrawer
					key={selectedRun.id}
					run={selectedRun}
					onClose={() => setSelectedRunId(null)}
				/>
			)}
		</>
	);
}
