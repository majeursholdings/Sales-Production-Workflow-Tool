"use client";

import { useMemo, useState } from "react";
import dayjs from "dayjs";
import { ChevronLeft, ChevronRight, Download, Search, Sparkles, X } from "lucide-react";
import { useDebounce } from "use-debounce";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { Table, downloadCsv, toCsv } from "@/components/tables";
import {
	errorCodeLabel,
	formatDuration,
	formatTokens,
	type AgentRunRecord,
} from "@/lib/aiAgentHub";
import { PROVIDER_INFO, modelLabel } from "@/lib/aiProviders";
import { naira } from "@/lib/costRequests";

type StatusFilter = "all" | "succeeded" | "failed";
type OutcomeFilter = "all" | "sent" | "approved" | "unsent";

const PAGE_SIZE = 15;

const requestTone = {
	open: "warning",
	approved: "success",
	declined: "danger",
} as const;

export default function HistoryTab({
	runs,
	onOpenRun,
}: {
	runs: AgentRunRecord[];
	onOpenRun: (runId: string) => void;
}) {
	const [query, setQuery] = useState("");
	const [debouncedQuery] = useDebounce(query, 200);
	const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
	const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>("all");
	const [page, setPage] = useState(1);

	const filtered = useMemo(() => {
		const q = debouncedQuery.trim().toLowerCase();
		return runs.filter((run) => {
			if (statusFilter !== "all" && run.status !== statusFilter) return false;
			if (outcomeFilter === "sent" && !run.costRequestId) return false;
			if (outcomeFilter === "approved" && run.costRequest?.status !== "approved")
				return false;
			if (outcomeFilter === "unsent" && !!run.costRequestId) return false;
			if (!q) return true;
			return (
				run.title.toLowerCase().includes(q) ||
				(run.targetName ?? "").toLowerCase().includes(q) ||
				run.actorName.toLowerCase().includes(q) ||
				run.category.toLowerCase().includes(q) ||
				run.model.toLowerCase().includes(q) ||
				PROVIDER_INFO[run.provider].label.toLowerCase().includes(q) ||
				(run.costRequestId ?? "").toLowerCase().includes(q) ||
				(run.costRequest?.clientName ?? "").toLowerCase().includes(q) ||
				(run.costRequest?.quoteNumber ?? "").toLowerCase().includes(q)
			);
		});
	}, [runs, debouncedQuery, statusFilter, outcomeFilter]);

	const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
	const safePage = Math.min(page, totalPages);
	const pageRows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

	const handleExport = () => {
		const csv = toCsv(filtered, [
			{ header: "Date", value: (r) => dayjs(r.createdAt).format("YYYY-MM-DD HH:mm") },
			{ header: "Title", value: (r) => r.title || r.targetName || "Custom design" },
			{ header: "Scope", value: (r) => r.scope },
			{ header: "Status", value: (r) => r.status },
			{ header: "Error", value: (r) => (r.errorCode ? errorCodeLabel(r.errorCode) : "") },
			{ header: "Provider", value: (r) => PROVIDER_INFO[r.provider].label },
			{ header: "Model", value: (r) => r.model },
			{ header: "Run by", value: (r) => r.actorName },
			{ header: "Photos", kind: "number", value: (r) => r.photoCount },
			{ header: "Matched parts", kind: "number", value: (r) => r.matchedPartsCount },
			{ header: "Missing parts", kind: "number", value: (r) => r.missingPartsCount },
			{ header: "Avg confidence %", kind: "number", value: (r) => r.avgConfidence ?? "" },
			{ header: "Latency (ms)", kind: "number", value: (r) => r.durationMs },
			{ header: "Total tokens", kind: "number", value: (r) => r.totalTokens ?? "" },
			{ header: "Estimated cost", kind: "money", value: (r) => r.estimatedCost ?? "" },
			{ header: "Cost request", value: (r) => r.costRequestId ?? "" },
			{ header: "Request status", value: (r) => r.costRequest?.status ?? "" },
		]);
		downloadCsv(csv, `ai-agent-history-${dayjs().format("YYYY-MM-DD")}.csv`);
	};

	const hasFilters = query.trim().length > 0 || statusFilter !== "all" || outcomeFilter !== "all";

	return (
		<Card flush className="overflow-hidden">
			{/* Toolbar */}
			<div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
				<div className="relative min-w-52 flex-1">
					<Search
						aria-hidden="true"
						className="pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-fg-tertiary"
					/>
					<input
						type="search"
						value={query}
						onChange={(e) => {
							setQuery(e.target.value);
							setPage(1);
						}}
						placeholder="Search title, staff, model, CR number or client…"
						aria-label="Search agent run history"
						className="h-9 w-full rounded-md border border-line-control bg-surface ps-9 pe-3 text-body text-fg focus:border-focus focus:outline-none"
					/>
				</div>

				<label className="flex items-center gap-2 text-small text-fg-secondary">
					<span className="sr-only">Filter by run status</span>
					<select
						value={statusFilter}
						onChange={(e) => {
							setStatusFilter(e.target.value as StatusFilter);
							setPage(1);
						}}
						className="h-9 rounded-md border border-line-control bg-surface px-2.5 text-body text-fg"
					>
						<option value="all">All statuses</option>
						<option value="succeeded">Succeeded</option>
						<option value="failed">Failed</option>
					</select>
				</label>

				<label className="flex items-center gap-2 text-small text-fg-secondary">
					<span className="sr-only">Filter by procurement outcome</span>
					<select
						value={outcomeFilter}
						onChange={(e) => {
							setOutcomeFilter(e.target.value as OutcomeFilter);
							setPage(1);
						}}
						className="h-9 rounded-md border border-line-control bg-surface px-2.5 text-body text-fg"
					>
						<option value="all">All outcomes</option>
						<option value="sent">Sent to procurement</option>
						<option value="approved">Approved by procurement</option>
						<option value="unsent">Not sent to procurement</option>
					</select>
				</label>

				{hasFilters && (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => {
							setQuery("");
							setStatusFilter("all");
							setOutcomeFilter("all");
							setPage(1);
						}}
					>
						<X aria-hidden="true" className="size-4" />
						Clear
					</Button>
				)}

				<Button
					size="sm"
					onClick={handleExport}
					disabled={filtered.length === 0}
					title="Download filtered runs as CSV"
				>
					<Download aria-hidden="true" className="size-4" />
					Export CSV
				</Button>
			</div>

			{pageRows.length === 0 ? (
				<div className="px-5 py-12 text-center text-body text-fg-secondary">
					{runs.length === 0
						? "No AI agent runs recorded yet."
						: "No runs match the current search or filters."}
				</div>
			) : (
				<Table className="min-w-210">
					<caption className="sr-only">AI agent result history</caption>
					<thead>
						<tr>
							<th scope="col">Design</th>
							<th scope="col">Status</th>
							<th scope="col">Model</th>
							<th scope="col">Parts &amp; confidence</th>
							<th scope="col" className="text-end">
								Estimate
							</th>
							<th scope="col" className="text-end">
								Latency &amp; tokens
							</th>
							<th scope="col">Outcome</th>
							<th scope="col">Run by</th>
						</tr>
					</thead>
					<tbody>
						{pageRows.map((run) => {
							const title =
								run.title ||
								(run.targetName
									? `Addition to ${run.targetName}`
									: "Custom design");
							return (
								<tr
									key={run.id}
									onClick={() => onOpenRun(run.id)}
									className="cursor-pointer transition-colors hover:bg-page"
								>
									<td>
										<div className="flex min-w-52 items-center gap-3">
											{run.images[0] ? (
												/* eslint-disable-next-line @next/next/no-img-element -- served from authenticated /api/storage route */
												<img
													src={run.images[0].src}
													alt=""
													className="size-10 shrink-0 rounded-md border border-line object-cover"
												/>
											) : (
												<span
													aria-hidden="true"
													className="grid size-10 shrink-0 place-items-center rounded-md border border-line bg-subtle text-fg-tertiary"
												>
													<Sparkles className="size-4" />
												</span>
											)}
											<div className="flex min-w-0 flex-col">
												<strong className="truncate text-fg">
													{title}
												</strong>
												<span className="truncate text-small text-fg-tertiary">
													{run.category ||
														(run.scope === "addition"
															? "Addition"
															: "New piece")}
													{" · "}
													{run.photoCount} photo
													{run.photoCount === 1 ? "" : "s"}
												</span>
											</div>
										</div>
									</td>
									<td>
										<div className="flex flex-col items-start gap-1">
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
											{run.status === "failed" && run.errorCode && (
												<span className="text-xs text-danger-fg">
													{errorCodeLabel(run.errorCode)}
												</span>
											)}
										</div>
									</td>
									<td>
										<div className="flex flex-col">
											<span className="font-bold text-fg">
												{PROVIDER_INFO[run.provider].label}
											</span>
											<span className="text-small text-fg-tertiary">
												{modelLabel(run.provider, run.model)}
											</span>
										</div>
									</td>
									<td className="tabular">
										{run.status === "succeeded" ? (
											<div className="flex flex-col">
												<span className="text-fg">
													{run.matchedPartsCount}/{run.materialPartsCount}{" "}
													matched
													{run.missingPartsCount > 0 && (
														<span className="text-warning-fg">
															{" "}
															· {run.missingPartsCount} missing
														</span>
													)}
												</span>
												<span className="text-small text-fg-tertiary">
													{run.avgConfidence !== null
														? `${run.avgConfidence}% avg conf.`
														: "—"}
													{run.lowConfidenceCount > 0
														? ` · ${run.lowConfidenceCount} flagged`
														: ""}
												</span>
											</div>
										) : (
											<span className="text-fg-tertiary">—</span>
										)}
									</td>
									<td className="text-end tabular">
										{run.estimatedPrice !== null ? (
											<div className="flex flex-col items-end">
												<strong className="text-fg">
													{naira(run.estimatedPrice)}
												</strong>
												<span className="text-xs text-fg-tertiary">
													cost {naira(run.estimatedCost ?? 0)}
												</span>
											</div>
										) : (
											<span className="text-fg-tertiary">—</span>
										)}
									</td>
									<td className="text-end tabular">
										<div className="flex flex-col items-end">
											<span className="text-fg">
												{formatDuration(run.durationMs)}
											</span>
											<span className="text-xs text-fg-tertiary">
												{run.totalTokens !== null
													? `${formatTokens(run.totalTokens)} tok`
													: "—"}
											</span>
										</div>
									</td>
									<td>
										{run.costRequest ? (
											<div className="flex flex-col items-start gap-0.5">
												<Badge
													variant={requestTone[run.costRequest.status]}
												>
													{run.costRequest.id}
												</Badge>
												<span className="text-xs text-fg-tertiary">
													{run.costRequest.quoteNumber}
												</span>
											</div>
										) : run.status === "succeeded" && run.readyForQuote ? (
											<Badge variant="info">Ready for quote</Badge>
										) : (
											<span className="text-small text-fg-tertiary">
												Not sent
											</span>
										)}
									</td>
									<td>
										<div className="flex flex-col">
											<span className="text-fg">
												{run.actorName || "Unknown"}
											</span>
											<span className="text-xs text-fg-tertiary tabular">
												{dayjs(run.createdAt).format("D MMM, HH:mm")}
											</span>
										</div>
									</td>
								</tr>
							);
						})}
					</tbody>
				</Table>
			)}

			{/* Pagination */}
			{filtered.length > PAGE_SIZE && (
				<nav
					aria-label="History pagination"
					className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3"
				>
					<span className="text-small text-fg-secondary tabular">
						Showing {(safePage - 1) * PAGE_SIZE + 1}–
						{Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length} runs
					</span>
					<div className="flex items-center gap-1">
						<Button
							size="sm"
							icon
							aria-label="Previous page"
							disabled={safePage <= 1}
							onClick={() => setPage((p) => Math.max(1, p - 1))}
						>
							<ChevronLeft />
						</Button>
						<span className="px-2 text-small text-fg-secondary tabular">
							Page {safePage} of {totalPages}
						</span>
						<Button
							size="sm"
							icon
							aria-label="Next page"
							disabled={safePage >= totalPages}
							onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
						>
							<ChevronRight />
						</Button>
					</div>
				</nav>
			)}
		</Card>
	);
}
