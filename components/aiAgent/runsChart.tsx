"use client";

import { useState } from "react";
import { Card, CardHeader } from "@/components/common/card";
import { SegmentedControl } from "@/components/common/segmented-control";
import { Table } from "@/components/tables";
import { formatDuration, niceCountAxis, type RunBucket } from "@/lib/aiAgentHub";
import { cn } from "@/lib/cn";

type View = "chart" | "table";

/** Succeeded vs. failed agent runs over time, with an accessible table toggle. */
export default function RunsChart({
	buckets,
	grain,
	succeeded,
	failed,
}: {
	buckets: RunBucket[];
	grain: "day" | "week";
	succeeded: number;
	failed: number;
}) {
	const [view, setView] = useState<View>("chart");
	const axis = niceCountAxis(Math.max(0, ...buckets.map((b) => Math.max(b.succeeded, b.failed))));
	const height = (value: number) => `${(value / axis.top) * 100}%`;

	return (
		<Card flush aria-labelledby="agent-runs-chart-title" className="overflow-hidden">
			<CardHeader>
				<div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
					<h2 id="agent-runs-chart-title">Run volume &amp; reliability</h2>
					<p className="text-small text-fg-tertiary">
						{grain === "day" ? "Daily" : "Weekly"} parts-agent runs
					</p>
				</div>
				<ul className="flex flex-wrap gap-x-5 gap-y-2 text-small">
					<li className="inline-flex items-center gap-2">
						<i aria-hidden="true" className="size-3 rounded-xs bg-accent" />
						Succeeded <b className="tabular">{succeeded}</b>
					</li>
					<li className="inline-flex items-center gap-2">
						<i aria-hidden="true" className="size-3 rounded-xs bg-danger" />
						Failed <b className="tabular">{failed}</b>
					</li>
				</ul>
				<SegmentedControl<View>
					label="Show as"
					value={view}
					onChange={setView}
					options={[
						{ value: "chart", label: "Chart" },
						{ value: "table", label: "Table" },
					]}
				/>
			</CardHeader>

			{view === "chart" ? (
				<div className="px-5 pt-7 pb-5">
					<div className="relative ms-10 h-56 border-b border-line-control">
						{axis.values.map((tick) => (
							<div
								key={tick}
								aria-hidden="true"
								className="absolute inset-x-0 border-t border-line"
								style={{ bottom: height(tick) }}
							>
								<span className="absolute inset-e-[calc(100%+8px)] -top-2.5 text-xs whitespace-nowrap text-fg-tertiary tabular">
									{tick}
								</span>
							</div>
						))}
						<div className="absolute inset-0 flex">
							{buckets.map((b, i) => (
								<button
									key={b.key}
									type="button"
									aria-label={`${b.full}: ${b.succeeded} succeeded, ${b.failed} failed${b.total > 0 ? `, avg ${formatDuration(b.avgDurationMs)}` : ""}`}
									className="group relative flex min-w-0 flex-1 cursor-default items-end justify-center gap-0.5 rounded-t-md px-1 hover:bg-accent-subtle focus-visible:bg-accent-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
								>
									<span
										className="w-4 max-w-4 min-w-0.75 flex-[0_1_16px] rounded-t-sm bg-accent"
										style={{ height: height(b.succeeded) }}
									/>
									<span
										className="w-4 max-w-4 min-w-0.75 flex-[0_1_16px] rounded-t-sm bg-danger"
										style={{ height: height(b.failed) }}
									/>
									<span
										aria-hidden="true"
										className={cn(
											"pointer-events-none absolute bottom-full z-10 mb-1 hidden min-w-48 flex-col gap-1 rounded-lg border border-line bg-surface p-3 text-start text-small text-fg shadow-[0_8px_24px_rgb(33_29_26/0.14)] group-hover:flex group-focus-visible:flex",
											i < buckets.length / 3
												? "inset-s-0"
												: i >= (buckets.length * 2) / 3
													? "inset-e-0"
													: "inset-s-1/2 -translate-x-1/2",
										)}
									>
										<span className="text-xs text-fg-tertiary">{b.full}</span>
										<span className="flex items-center justify-between gap-3">
											<span className="inline-flex items-center gap-1.5 text-fg-secondary">
												<i className="h-0.5 w-2.5 rounded-xs bg-accent" />
												Succeeded
											</span>
											<b className="tabular">{b.succeeded}</b>
										</span>
										<span className="flex items-center justify-between gap-3">
											<span className="inline-flex items-center gap-1.5 text-fg-secondary">
												<i className="h-0.5 w-2.5 rounded-xs bg-danger" />
												Failed
											</span>
											<b className="tabular">{b.failed}</b>
										</span>
										{b.total > 0 && (
											<>
												<hr className="my-0.5 border-line" />
												<span className="flex items-center justify-between gap-3 text-fg-secondary">
													<span>Avg latency</span>
													<b className="text-fg tabular">
														{formatDuration(b.avgDurationMs)}
													</b>
												</span>
												{b.avgConfidence !== null && (
													<span className="flex items-center justify-between gap-3 text-fg-secondary">
														<span>Avg confidence</span>
														<b className="text-fg tabular">
															{b.avgConfidence}%
														</b>
													</span>
												)}
											</>
										)}
									</span>
								</button>
							))}
						</div>
					</div>
					<div aria-hidden="true" className="ms-10 flex pt-2">
						{buckets.map((b, i) => (
							<span
								key={b.key}
								className="min-w-0 flex-1 text-center text-xs whitespace-nowrap text-fg-tertiary"
							>
								{buckets.length > 10 && i % 2 === 1 ? "" : b.label}
							</span>
						))}
					</div>
				</div>
			) : (
				<Table className="min-w-130 [&_td:not(:first-child)]:text-end [&_th:not(:first-child)]:text-end">
					<caption className="sr-only">
						Agent runs by {grain === "day" ? "day" : "week"}
					</caption>
					<thead>
						<tr>
							<th scope="col">Period</th>
							<th scope="col">Succeeded</th>
							<th scope="col">Failed</th>
							<th scope="col">Avg latency</th>
							<th scope="col">Avg confidence</th>
						</tr>
					</thead>
					<tbody>
						{buckets.map((b) => (
							<tr key={b.key}>
								<td>{b.full}</td>
								<td className="tabular">{b.succeeded}</td>
								<td className="tabular">{b.failed}</td>
								<td className="tabular">
									{b.total > 0 ? formatDuration(b.avgDurationMs) : "—"}
								</td>
								<td className="tabular">
									{b.avgConfidence !== null ? `${b.avgConfidence}%` : "—"}
								</td>
							</tr>
						))}
					</tbody>
				</Table>
			)}
		</Card>
	);
}
