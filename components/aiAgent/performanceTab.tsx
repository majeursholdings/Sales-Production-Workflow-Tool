"use client";

import { AlertTriangle, CheckCircle2, Settings, Sparkles, TrendingUp, Users } from "lucide-react";
import { Badge, Chip } from "@/components/common/badge";
import { Button, LinkButton } from "@/components/common/buttons";
import { Card, CardHeader } from "@/components/common/card";
import { Table } from "@/components/tables";
import {
	formatDuration,
	formatTokens,
	type AgentPerformanceSummary,
	type AgentRunRecord,
} from "@/lib/aiAgentHub";
import { PROVIDER_INFO, modelLabel, type AiSettingsView } from "@/lib/aiProviders";
import { agentRuleSummary, type AgentRules } from "@/lib/companySettings";
import RunsChart from "./runsChart";

export default function PerformanceTab({
	perf,
	recentRuns,
	settings,
	rules,
	onOpenRun,
	onViewAllHistory,
}: {
	perf: AgentPerformanceSummary;
	recentRuns: AgentRunRecord[];
	settings: AiSettingsView;
	rules: AgentRules;
	onOpenRun: (runId: string) => void;
	onViewAllHistory: () => void;
}) {
	const activeProvider = settings.providers.find((p) => p.provider === settings.defaultProvider)!;
	const totalResolutions =
		perf.resolutions.kept +
		perf.resolutions.dropped +
		perf.resolutions.substituted +
		perf.resolutions.oneOff;

	return (
		<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
			{/* Main column */}
			<div className="flex min-w-0 flex-col gap-6">
				<RunsChart
					buckets={perf.buckets}
					grain={perf.grain}
					succeeded={perf.succeededRuns}
					failed={perf.failedRuns}
				/>

				{/* Model & provider comparison */}
				<Card flush aria-labelledby="provider-model-heading" className="overflow-hidden">
					<CardHeader>
						<div className="flex flex-1 flex-col gap-0.5">
							<h2 id="provider-model-heading">Performance by provider &amp; model</h2>
							<p className="text-small text-fg-tertiary">
								Reliability, speed, confidence and inventory match rate across
								models used in this period.
							</p>
						</div>
					</CardHeader>
					{perf.byProviderModel.length === 0 ? (
						<div className="px-5 py-8 text-center text-body text-fg-secondary">
							No agent runs recorded in this period yet.
						</div>
					) : (
						<Table className="min-w-165 [&_td:not(:first-child)]:text-end [&_th:not(:first-child)]:text-end">
							<caption className="sr-only">
								AI agent performance broken down by provider and model
							</caption>
							<thead>
								<tr>
									<th scope="col">Provider &amp; model</th>
									<th scope="col">Runs</th>
									<th scope="col">Success</th>
									<th scope="col">Avg latency</th>
									<th scope="col">Confidence</th>
									<th scope="col">Match rate</th>
									<th scope="col">Avg tokens</th>
								</tr>
							</thead>
							<tbody>
								{perf.byProviderModel.map((row) => (
									<tr key={row.key}>
										<td>
											<div className="flex flex-col">
												<strong className="text-fg">
													{PROVIDER_INFO[row.provider].label}
												</strong>
												<span className="text-small text-fg-tertiary">
													{modelLabel(row.provider, row.model)}
												</span>
											</div>
										</td>
										<td className="tabular">
											<span className="font-bold text-fg">{row.runs}</span>
											{row.failed > 0 && (
												<span className="ms-1 text-small text-danger-fg">
													({row.failed} err)
												</span>
											)}
										</td>
										<td className="tabular">
											<Badge
												variant={
													row.successRate >= 95
														? "success"
														: row.successRate >= 80
															? "warning"
															: "danger"
												}
											>
												{row.successRate}%
											</Badge>
										</td>
										<td className="tabular">
											{formatDuration(row.avgDurationMs)}
										</td>
										<td className="tabular">
											{row.avgConfidence !== null
												? `${row.avgConfidence}%`
												: "—"}
										</td>
										<td className="tabular">
											{row.matchRate !== null ? `${row.matchRate}%` : "—"}
										</td>
										<td className="tabular">{formatTokens(row.avgTokens)}</td>
									</tr>
								))}
							</tbody>
						</Table>
					)}
				</Card>

				{/* Recent runs quick glance */}
				<Card flush aria-labelledby="recent-runs-heading" className="overflow-hidden">
					<CardHeader>
						<div className="flex flex-1 flex-col gap-0.5">
							<h2 id="recent-runs-heading">Latest runs</h2>
							<p className="text-small text-fg-tertiary">
								Most recent custom designs processed by the agent.
							</p>
						</div>
						<Button size="sm" onClick={onViewAllHistory}>
							View full history
						</Button>
					</CardHeader>
					{recentRuns.length === 0 ? (
						<div className="flex flex-col items-center gap-3 px-5 py-8 text-center">
							<p className="text-body text-fg-secondary">
								Once staff run the parts agent on a custom design photo, every
								result appears here.
							</p>
							<LinkButton href="/furniture-types/custom-design" size="sm">
								Try custom design from photo
							</LinkButton>
						</div>
					) : (
						<ul className="divide-y divide-line">
							{recentRuns.slice(0, 5).map((run) => (
								<li key={run.id}>
									<button
										type="button"
										onClick={() => onOpenRun(run.id)}
										className="flex w-full cursor-pointer items-center gap-3 px-5 py-3 text-start transition-colors hover:bg-page"
									>
										{run.images[0] ? (
											/* eslint-disable-next-line @next/next/no-img-element -- served from authenticated /api/storage route */
											<img
												src={run.images[0].src}
												alt=""
												className="size-11 shrink-0 rounded-md border border-line object-cover"
											/>
										) : (
											<span
												aria-hidden="true"
												className="grid size-11 shrink-0 place-items-center rounded-md border border-line bg-subtle text-fg-tertiary"
											>
												<Sparkles className="size-4" />
											</span>
										)}
										<div className="flex min-w-0 flex-1 flex-col gap-0.5">
											<span className="truncate font-bold text-fg">
												{run.title ||
													(run.targetName
														? `Addition to ${run.targetName}`
														: "Custom design")}
											</span>
											<span className="truncate text-small text-fg-secondary">
												{PROVIDER_INFO[run.provider].label} (
												{modelLabel(run.provider, run.model)}) ·{" "}
												{run.actorName || "Staff"} ·{" "}
												{formatDuration(run.durationMs)}
											</span>
										</div>
										<div className="flex shrink-0 items-center gap-2">
											{run.status === "succeeded" ? (
												<span className="text-small text-fg-secondary tabular max-sm:hidden">
													{run.matchedPartsCount}/{run.materialPartsCount}{" "}
													matched
													{run.avgConfidence !== null
														? ` · ${run.avgConfidence}%`
														: ""}
												</span>
											) : null}
											<Badge
												variant={
													run.status === "succeeded"
														? "success"
														: "danger"
												}
											>
												{run.status === "succeeded"
													? "Succeeded"
													: "Failed"}
											</Badge>
										</div>
									</button>
								</li>
							))}
						</ul>
					)}
				</Card>
			</div>

			{/* Side column */}
			<div className="flex flex-col gap-6">
				{/* Procurement accuracy & feedback */}
				<Card aria-labelledby="procurement-outcomes-heading">
					<div className="flex items-center gap-2">
						<TrendingUp aria-hidden="true" className="size-4 text-fg-secondary" />
						<h3 id="procurement-outcomes-heading">Procurement outcomes</h3>
					</div>
					{perf.sentToProcurementCount === 0 ? (
						<p className="text-small text-fg-secondary">
							No runs in this period have been sent to procurement yet. Once linked to
							a cost request, approval rate and part corrections appear here.
						</p>
					) : (
						<div className="flex flex-col gap-3">
							<dl className="grid grid-cols-3 gap-2 rounded-md border border-line bg-page p-3 text-center">
								<div>
									<dt className="text-xs text-fg-tertiary">Approved</dt>
									<dd className="text-h3 font-bold text-success-fg tabular">
										{perf.approvedCount}
									</dd>
								</div>
								<div>
									<dt className="text-xs text-fg-tertiary">In review</dt>
									<dd className="text-h3 font-bold text-warning-fg tabular">
										{perf.openCount}
									</dd>
								</div>
								<div>
									<dt className="text-xs text-fg-tertiary">Declined</dt>
									<dd className="text-h3 font-bold text-danger-fg tabular">
										{perf.declinedCount}
									</dd>
								</div>
							</dl>
							{perf.avgCostDeltaPercent !== null && (
								<p className="text-small text-fg-secondary">
									Approved cost averages{" "}
									<b className="text-fg tabular">
										{perf.avgCostDeltaPercent >= 0 ? "+" : ""}
										{perf.avgCostDeltaPercent}%
									</b>{" "}
									vs. the agent&apos;s initial estimate.
								</p>
							)}
							{totalResolutions > 0 && (
								<div className="flex flex-col gap-1.5">
									<span className="text-overline text-fg-tertiary uppercase">
										Flagged part resolutions ({totalResolutions})
									</span>
									<div className="flex flex-wrap gap-1.5">
										<Chip>Kept: {perf.resolutions.kept}</Chip>
										<Chip>Substituted: {perf.resolutions.substituted}</Chip>
										<Chip>One-off: {perf.resolutions.oneOff}</Chip>
										<Chip>
											Added to stock: {perf.resolutions.addedToInventory}
										</Chip>
										<Chip>Dropped: {perf.resolutions.dropped}</Chip>
									</div>
								</div>
							)}
						</div>
					)}
				</Card>

				{/* Top inventory gaps */}
				<Card aria-labelledby="inventory-gaps-heading">
					<div className="flex items-center justify-between gap-2">
						<h3 id="inventory-gaps-heading">Top unmatched parts</h3>
						<span className="text-small text-fg-tertiary tabular">
							{perf.totalMissingParts} total
						</span>
					</div>
					{perf.topMissingParts.length === 0 ? (
						<p className="text-small text-fg-secondary">
							No unmatched parts recorded in this period.
						</p>
					) : (
						<ul className="flex flex-col divide-y divide-line">
							{perf.topMissingParts.map((item) => (
								<li key={item.name} className="py-2 first:pt-0 last:pb-0">
									<button
										type="button"
										onClick={() => onOpenRun(item.sampleRunId)}
										className="flex w-full cursor-pointer items-center justify-between gap-2 text-start text-body hover:text-accent-fg"
									>
										<span className="min-w-0 truncate">{item.name}</span>
										<Badge variant="warning">{item.count}×</Badge>
									</button>
								</li>
							))}
						</ul>
					)}
				</Card>

				{/* Failure breakdown (only when there are failures) */}
				{perf.errorBreakdown.length > 0 && (
					<Card aria-labelledby="error-breakdown-heading">
						<div className="flex items-center gap-2">
							<AlertTriangle aria-hidden="true" className="size-4 text-danger-fg" />
							<h3 id="error-breakdown-heading">Failure reasons</h3>
						</div>
						<ul className="flex flex-col divide-y divide-line text-small">
							{perf.errorBreakdown.map((err) => (
								<li
									key={err.code}
									className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
								>
									<span className="text-fg-secondary">{err.label}</span>
									<Badge variant="danger">{err.count}</Badge>
								</li>
							))}
						</ul>
					</Card>
				)}

				{/* Staff usage */}
				{perf.byActor.length > 0 && (
					<Card aria-labelledby="staff-usage-heading">
						<div className="flex items-center gap-2">
							<Users aria-hidden="true" className="size-4 text-fg-secondary" />
							<h3 id="staff-usage-heading">Usage by team member</h3>
						</div>
						<ul className="flex flex-col divide-y divide-line text-small">
							{perf.byActor.map((actor) => (
								<li
									key={actor.actorName}
									className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
								>
									<div className="flex min-w-0 flex-col">
										<span className="truncate font-bold text-fg">
											{actor.actorName}
										</span>
										<span className="text-fg-tertiary">
											{actor.sentToProcurement} sent to procurement
											{actor.avgConfidence !== null
												? ` · ${actor.avgConfidence}% avg conf.`
												: ""}
										</span>
									</div>
									<span className="shrink-0 font-bold text-fg tabular">
										{actor.runs} run{actor.runs === 1 ? "" : "s"}
									</span>
								</li>
							))}
						</ul>
					</Card>
				)}

				{/* Current configuration card */}
				<Card aria-labelledby="active-config-heading" className="bg-page">
					<div className="flex items-center justify-between gap-2">
						<div className="flex items-center gap-2">
							<Settings aria-hidden="true" className="size-4 text-fg-secondary" />
							<h3 id="active-config-heading">Active configuration</h3>
						</div>
						<Badge
							variant={
								activeProvider.hasKey && settings.canStoreKeys
									? "success"
									: "warning"
							}
						>
							{activeProvider.hasKey && settings.canStoreKeys ? "Ready" : "Needs key"}
						</Badge>
					</div>
					<dl className="grid grid-cols-2 gap-2 text-small">
						<div>
							<dt className="text-fg-tertiary">Provider</dt>
							<dd className="font-bold text-fg">
								{PROVIDER_INFO[activeProvider.provider].label}
							</dd>
						</div>
						<div>
							<dt className="text-fg-tertiary">Model</dt>
							<dd className="truncate font-bold text-fg" title={activeProvider.model}>
								{modelLabel(activeProvider.provider, activeProvider.model)}
							</dd>
						</div>
						<div>
							<dt className="text-fg-tertiary">Confidence bar</dt>
							<dd className="font-bold text-fg tabular">{rules.threshold}%</dd>
						</div>
						<div>
							<dt className="text-fg-tertiary">Workshop context</dt>
							<dd className="font-bold text-fg">
								{settings.context.trim() ? (
									<span className="inline-flex items-center gap-1 text-success-fg">
										<CheckCircle2 aria-hidden="true" className="size-3.5" />
										Set
									</span>
								) : (
									"Empty"
								)}
							</dd>
						</div>
					</dl>
					<p className="text-small text-fg-secondary">{agentRuleSummary(rules)}</p>
					<LinkButton href="/settings/agent" size="sm" className="self-start">
						Edit provider &amp; rules
					</LinkButton>
				</Card>
			</div>
		</div>
	);
}
