"use client";

import { useState } from "react";
import dayjs from "dayjs";
import {
	AlertTriangle,
	ArrowUpRight,
	CheckCircle2,
	Clock,
	Cpu,
	FileText,
	Image as ImageIcon,
	Layers,
} from "lucide-react";
import { Badge, Chip } from "@/components/common/badge";
import { LinkButton } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { Drawer } from "@/components/common/drawer";
import { Confidence } from "@/components/costRequests/partsTable";
import RequestPhoto, { toneClass } from "@/components/costRequests/requestPhoto";
import MaterialThumb from "@/components/suppliers/materialThumb";
import {
	errorCodeLabel,
	formatDuration,
	formatTokens,
	type AgentRunRecord,
} from "@/lib/aiAgentHub";
import { PROVIDER_INFO, modelLabel } from "@/lib/aiProviders";
import { cn } from "@/lib/cn";
import { naira } from "@/lib/costRequests";
import { assessDesign } from "@/lib/customDesign";

const requestStatusTone = {
	open: "warning",
	approved: "success",
	declined: "danger",
} as const;

const requestStatusLabel = {
	open: "In review",
	approved: "Approved",
	declined: "Declined",
} as const;

/** Full inspector drawer for a single historical AI agent run. */
export default function RunDetailDrawer({
	run,
	onClose,
}: {
	run: AgentRunRecord;
	onClose: () => void;
}) {
	const [focus, setFocus] = useState<string | null>(null);
	const [activeImage, setActiveImage] = useState(0);

	const providerName = PROVIDER_INFO[run.provider].label;
	const displayTitle =
		run.title || (run.targetName ? `Addition to ${run.targetName}` : "Custom design run");

	const assessment = run.result
		? assessDesign(
				run.result,
				{},
				{
					threshold: run.thresholdUsed,
					directToQuote: true,
					lowStockToProcurement: false,
					suggestSubstitutes: true,
				},
			)
		: null;

	const currentImage = run.images[activeImage] ?? run.images[0];
	const costDelta =
		run.costRequest?.status === "approved" &&
		run.costRequest.approvedCost !== null &&
		run.estimatedCost !== null &&
		run.estimatedCost > 0
			? Math.round(
					((run.costRequest.approvedCost - run.estimatedCost) / run.estimatedCost) * 1000,
				) / 10
			: null;

	return (
		<Drawer
			title={displayTitle}
			description={
				<span className="flex flex-wrap items-center gap-2">
					<Badge variant={run.status === "succeeded" ? "success" : "danger"}>
						{run.status === "succeeded" ? "Succeeded" : "Failed"}
					</Badge>
					<span>
						{dayjs(run.createdAt).format("D MMM YYYY, HH:mm")} ·{" "}
						{run.actorName || "Unknown user"}
					</span>
				</span>
			}
			onClose={onClose}
			footer={
				<>
					{run.costRequest && (
						<LinkButton
							variant="primary"
							href={`/cost-requests?request=${encodeURIComponent(run.costRequest.id)}`}
						>
							Open {run.costRequest.id}
							<ArrowUpRight aria-hidden="true" className="size-4" />
						</LinkButton>
					)}
					<span className="flex-1" />
					<LinkButton href="/settings/agent">Agent settings</LinkButton>
				</>
			}
		>
			{/* Telemetry strip */}
			<dl className="grid grid-cols-2 gap-3 rounded-lg border border-line bg-page p-3.5 text-small sm:grid-cols-4">
				<div className="flex flex-col gap-0.5">
					<dt className="flex items-center gap-1 text-overline text-fg-tertiary uppercase">
						<Cpu aria-hidden="true" className="size-3.5" />
						Model
					</dt>
					<dd className="font-bold text-fg">{providerName}</dd>
					<dd className="truncate text-fg-secondary" title={run.model}>
						{modelLabel(run.provider, run.model)}
					</dd>
				</div>
				<div className="flex flex-col gap-0.5">
					<dt className="flex items-center gap-1 text-overline text-fg-tertiary uppercase">
						<Clock aria-hidden="true" className="size-3.5" />
						Latency
					</dt>
					<dd className="font-bold text-fg tabular">{formatDuration(run.durationMs)}</dd>
					<dd className="text-fg-secondary">
						{run.temperature !== null
							? `Temp ${run.temperature.toFixed(2)}`
							: "Default temp"}
					</dd>
				</div>
				<div className="flex flex-col gap-0.5">
					<dt className="flex items-center gap-1 text-overline text-fg-tertiary uppercase">
						<Layers aria-hidden="true" className="size-3.5" />
						Tokens
					</dt>
					<dd className="font-bold text-fg tabular">{formatTokens(run.totalTokens)}</dd>
					<dd className="text-fg-secondary tabular">
						{run.inputTokens !== null || run.outputTokens !== null
							? `${formatTokens(run.inputTokens)} in · ${formatTokens(run.outputTokens)} out`
							: "Not reported"}
					</dd>
				</div>
				<div className="flex flex-col gap-0.5">
					<dt className="flex items-center gap-1 text-overline text-fg-tertiary uppercase">
						<CheckCircle2 aria-hidden="true" className="size-3.5" />
						Confidence
					</dt>
					<dd className="font-bold text-fg tabular">
						{run.avgConfidence !== null ? `${run.avgConfidence}% avg` : "—"}
					</dd>
					<dd className="text-fg-secondary">Threshold {run.thresholdUsed}%</dd>
				</div>
			</dl>

			{/* Failure diagnostic */}
			{run.status === "failed" && (
				<div
					role="alert"
					className="flex items-start gap-3 rounded-md border border-danger-line bg-danger-subtle p-3.5 text-body"
				>
					<AlertTriangle
						aria-hidden="true"
						className="mt-0.5 size-5 shrink-0 text-danger-fg"
					/>
					<div className="flex min-w-0 flex-col gap-1">
						<b className="text-danger-fg">{errorCodeLabel(run.errorCode)}</b>
						<p className="text-fg">
							{run.errorMessage || "The agent could not complete this run."}
						</p>
					</div>
				</div>
			)}

			{/* Photos with pins */}
			{run.images.length > 0 && (
				<section aria-labelledby="run-photos-heading" className="flex flex-col gap-2.5">
					<div className="flex items-center justify-between gap-2">
						<h3 id="run-photos-heading" className="flex items-center gap-1.5 text-h3">
							<ImageIcon aria-hidden="true" className="size-4 text-fg-secondary" />
							Uploaded assets ({run.images.length})
						</h3>
						<span className="text-small text-fg-secondary">
							Photo {activeImage + 1} of {run.images.length}
							{activeImage === 0 && assessment ? " · click pins to inspect" : ""}
						</span>
					</div>
					{currentImage && (
						<RequestPhoto
							image={currentImage}
							rows={activeImage === 0 && assessment ? assessment.rows : []}
							focus={focus}
							onFocus={setFocus}
						/>
					)}
					{run.images.length > 1 && (
						<ul className="flex flex-wrap gap-2" aria-label="Run photos">
							{run.images.map((img, i) => (
								<li key={img.src}>
									<button
										type="button"
										onClick={() => setActiveImage(i)}
										aria-current={i === activeImage ? "true" : undefined}
										aria-label={`Show photo ${i + 1}`}
										className={cn(
											"block cursor-pointer overflow-hidden rounded-md border-2",
											i === activeImage ? "border-accent" : "border-line",
										)}
									>
										{/* eslint-disable-next-line @next/next/no-img-element -- served from authenticated /api/storage route */}
										<img
											src={img.src}
											alt={img.alt}
											className="size-12 object-cover"
										/>
									</button>
								</li>
							))}
						</ul>
					)}
				</section>
			)}

			{/* Request inputs */}
			<section aria-labelledby="run-input-heading" className="flex flex-col gap-2">
				<h3 id="run-input-heading" className="text-h3">
					Request input
				</h3>
				<dl className="grid grid-cols-2 gap-3 rounded-md border border-line bg-page p-3 text-body">
					<div>
						<dt className="text-overline text-fg-tertiary uppercase">Scope</dt>
						<dd>
							{run.scope === "addition" && run.targetName
								? `Addition to ${run.targetName}`
								: "New piece"}
						</dd>
					</div>
					<div>
						<dt className="text-overline text-fg-tertiary uppercase">Category</dt>
						<dd>{run.category || "Unmatched"}</dd>
					</div>
					<div>
						<dt className="text-overline text-fg-tertiary uppercase">Size</dt>
						<dd>{run.size || "Not given"}</dd>
					</div>
					<div>
						<dt className="text-overline text-fg-tertiary uppercase">Quantity</dt>
						<dd className="tabular">{run.quantity}</dd>
					</div>
					{run.description && (
						<div className="col-span-2">
							<dt className="text-overline text-fg-tertiary uppercase">
								Description
							</dt>
							<dd className="text-fg-secondary">{run.description}</dd>
						</div>
					)}
				</dl>
			</section>

			{/* Linked procurement outcome */}
			{run.costRequest && (
				<Card className="gap-2.5 bg-page p-4">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex items-center gap-2">
							<FileText aria-hidden="true" className="size-4 text-fg-secondary" />
							<h3 className="text-h3">Procurement outcome · {run.costRequest.id}</h3>
						</div>
						<Badge variant={requestStatusTone[run.costRequest.status]}>
							{requestStatusLabel[run.costRequest.status]}
						</Badge>
					</div>
					<dl className="grid grid-cols-2 gap-3 text-small">
						<div>
							<dt className="text-fg-tertiary">Quote &amp; client</dt>
							<dd className="font-bold text-fg">
								{run.costRequest.quoteNumber} · {run.costRequest.clientName}
							</dd>
						</div>
						<div>
							<dt className="text-fg-tertiary">Approved cost</dt>
							<dd className="font-bold text-fg tabular">
								{run.costRequest.approvedCost !== null
									? naira(run.costRequest.approvedCost)
									: "Pending"}
								{costDelta !== null && (
									<span
										className={cn(
											"ms-1.5 font-normal",
											Math.abs(costDelta) <= 10
												? "text-success-fg"
												: "text-warning-fg",
										)}
									>
										({costDelta >= 0 ? "+" : ""}
										{costDelta}% vs estimate)
									</span>
								)}
							</dd>
						</div>
					</dl>
					{run.costRequest.status === "approved" && (
						<div className="flex flex-wrap gap-1.5 pt-1">
							<Chip>Kept: {run.costRequest.resolutions.kept}</Chip>
							<Chip>Substituted: {run.costRequest.resolutions.substituted}</Chip>
							<Chip>One-off priced: {run.costRequest.resolutions.oneOff}</Chip>
							<Chip>
								Added to inventory: {run.costRequest.resolutions.addedToInventory}
							</Chip>
							<Chip>Dropped: {run.costRequest.resolutions.dropped}</Chip>
						</div>
					)}
				</Card>
			)}

			{/* Parts list */}
			{assessment && run.result && (
				<>
					<section aria-labelledby="run-parts-heading" className="flex flex-col gap-2">
						<div className="flex flex-wrap items-baseline justify-between gap-2">
							<h3 id="run-parts-heading" className="text-h3">
								Parts &amp; labour ({assessment.rows.length})
							</h3>
							<span className="text-small text-fg-secondary tabular">
								{run.matchedPartsCount}/{run.materialPartsCount} matched ·{" "}
								{run.missingPartsCount} missing · {run.lowConfidenceCount} below{" "}
								{run.thresholdUsed}%
							</span>
						</div>
						<ul className="flex flex-col rounded-md border border-line bg-surface">
							{assessment.rows.map((row) => {
								const focused = focus === row.part.id;
								return (
									<li
										key={row.part.id}
										className={cn(
											"grid grid-cols-[26px_36px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-1 border-t border-line px-3 py-2.5 first:border-t-0",
											focused && "bg-accent-subtle",
										)}
									>
										<button
											type="button"
											onClick={() => setFocus(focused ? null : row.part.id)}
											aria-pressed={focused}
											className={cn(
												"grid size-6.5 cursor-pointer place-items-center rounded-full text-xs font-bold",
												toneClass[row.tone],
											)}
										>
											{row.num}
										</button>
										{row.sku ? (
											<MaterialThumb sku={row.sku} />
										) : (
											<span
												aria-hidden="true"
												className="size-9 rounded-md border border-line bg-subtle"
											/>
										)}
										<div className="flex min-w-0 flex-col gap-0.5">
											<b className="text-body">{row.name}</b>
											<span className="text-small text-fg-secondary">
												{row.part.use ? `${row.part.use} · ` : ""}
												{row.skuLine}
											</span>
											<div className="mt-0.5 flex flex-wrap items-center gap-2">
												<Confidence
													value={row.part.confidence}
													threshold={run.thresholdUsed}
												/>
												{row.badge && (
													<Badge variant={row.badge.tone}>
														{row.badge.label}
													</Badge>
												)}
											</div>
											{(row.part.doubt || row.part.note) && (
												<span className="text-small text-fg-tertiary">
													{row.part.doubt ?? row.part.note}
												</span>
											)}
										</div>
										<div className="flex flex-col items-end text-end tabular">
											<b className="text-body">
												{row.line === null ? "Unpriced" : naira(row.line)}
											</b>
											<span className="text-small text-fg-secondary">
												{row.qty} {row.unit}
											</span>
										</div>
									</li>
								);
							})}
						</ul>
					</section>

					<Card className="gap-1.5 bg-page p-4 text-body">
						<div className="flex justify-between gap-3">
							<span className="text-fg-secondary">Estimated cost per piece</span>
							<span className="tabular">{naira(assessment.cost)}</span>
						</div>
						<div className="flex justify-between gap-3">
							<span className="text-fg-secondary">
								Markup ({run.result.markupPercent}%
								{run.result.markupCategory ? `, ${run.result.markupCategory}` : ""})
							</span>
							<span className="tabular">{naira(assessment.markup)}</span>
						</div>
						<hr className="my-1 border-line" />
						<div className="flex justify-between gap-3 font-bold">
							<span>Estimated price per piece</span>
							<span className="tabular">{naira(assessment.price)}</span>
						</div>
						{run.result.labourNote && (
							<p className="pt-1 text-small text-fg-secondary">
								{run.result.labourNote}
							</p>
						)}
					</Card>
				</>
			)}
		</Drawer>
	);
}
