"use client";

import { useMemo, useState, useTransition } from "react";
import dayjs from "dayjs";
import {
	ArrowUpRight,
	Download,
	HardDrive,
	Image as ImageIcon,
	Search,
	Trash2,
	X,
} from "lucide-react";
import { toast } from "sonner";
import { useDebounce } from "use-debounce";
import { deleteUnusedAgentAssetAction } from "@/app/(dashboard)/ai-agent/actions";
import { Badge, Chip } from "@/components/common/badge";
import { Button, LinkButton } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { Drawer } from "@/components/common/drawer";
import { ConfirmDialog } from "@/components/common/modal";
import { formatBytes, type AgentAsset, type AgentAssetUsage } from "@/lib/aiAgentHub";
import { PROVIDER_INFO } from "@/lib/aiProviders";

type UsageFilter = "all" | AgentAssetUsage;

const usageBadge: Record<
	AgentAssetUsage,
	{ label: string; variant: "success" | "info" | "neutral" }
> = {
	linked: { label: "Used in run", variant: "success" },
	request_only: { label: "Cost request", variant: "info" },
	unused: { label: "Unused", variant: "neutral" },
};

export default function AssetsTab({
	assets,
	onAssetDeleted,
	onOpenRun,
}: {
	assets: AgentAsset[];
	onAssetDeleted: (objectPath: string) => void;
	onOpenRun: (runId: string) => void;
}) {
	const [query, setQuery] = useState("");
	const [debouncedQuery] = useDebounce(query, 200);
	const [usageFilter, setUsageFilter] = useState<UsageFilter>("all");
	const [selected, setSelected] = useState<AgentAsset | null>(null);
	const [confirmDelete, setConfirmDelete] = useState<AgentAsset | null>(null);
	const [deleting, startDelete] = useTransition();

	const stats = useMemo(() => {
		let totalBytes = 0;
		let linked = 0;
		let requestOnly = 0;
		let unused = 0;
		for (const a of assets) {
			if (a.sizeBytes) totalBytes += a.sizeBytes;
			if (a.usage === "linked") linked++;
			else if (a.usage === "request_only") requestOnly++;
			else unused++;
		}
		return { totalBytes, linked, requestOnly, unused };
	}, [assets]);

	const filtered = useMemo(() => {
		const q = debouncedQuery.trim().toLowerCase();
		return assets.filter((asset) => {
			if (usageFilter !== "all" && asset.usage !== usageFilter) return false;
			if (!q) return true;
			return (
				asset.fileName.toLowerCase().includes(q) ||
				asset.alt.toLowerCase().includes(q) ||
				asset.runs.some(
					(r) =>
						r.title.toLowerCase().includes(q) || r.actorName.toLowerCase().includes(q),
				) ||
				asset.costRequests.some(
					(cr) =>
						cr.id.toLowerCase().includes(q) ||
						cr.title.toLowerCase().includes(q) ||
						cr.quoteNumber.toLowerCase().includes(q),
				)
			);
		});
	}, [assets, debouncedQuery, usageFilter]);

	const handleConfirmDelete = () => {
		if (!confirmDelete || deleting) return;
		const target = confirmDelete;
		startDelete(async () => {
			const res = await deleteUnusedAgentAssetAction(target.objectPath);
			if (!res.ok) {
				toast.error(res.message);
				setConfirmDelete(null);
				return;
			}
			toast.success("Unused asset removed from storage.");
			onAssetDeleted(target.objectPath);
			if (selected?.objectPath === target.objectPath) setSelected(null);
			setConfirmDelete(null);
		});
	};

	return (
		<>
			<Card flush className="overflow-hidden">
				{/* Storage summary & filters */}
				<div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-page px-5 py-3 text-small">
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-fg-secondary">
						<span className="inline-flex items-center gap-1.5 font-bold text-fg tabular">
							<ImageIcon aria-hidden="true" className="size-4 text-fg-secondary" />
							{assets.length} photo{assets.length === 1 ? "" : "s"}
						</span>
						<span className="inline-flex items-center gap-1.5 tabular">
							<HardDrive aria-hidden="true" className="size-4 text-fg-tertiary" />
							{formatBytes(stats.totalBytes)} in storage
						</span>
						<span className="tabular">
							{stats.linked} in runs · {stats.requestOnly} in requests only ·{" "}
							{stats.unused} unused
						</span>
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
					<div className="relative min-w-52 flex-1">
						<Search
							aria-hidden="true"
							className="pointer-events-none absolute inset-s-3 top-1/2 size-4 -translate-y-1/2 text-fg-tertiary"
						/>
						<input
							type="search"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder="Search photo filename, design title, staff or CR number…"
							aria-label="Search uploaded agent assets"
							className="h-9 w-full rounded-md border border-line-control bg-surface ps-9 pe-3 text-body text-fg focus:border-focus focus:outline-none"
						/>
					</div>

					<label className="flex items-center gap-2 text-small text-fg-secondary">
						<span className="sr-only">Filter assets by usage</span>
						<select
							value={usageFilter}
							onChange={(e) => setUsageFilter(e.target.value as UsageFilter)}
							className="h-9 rounded-md border border-line-control bg-surface px-2.5 text-body text-fg"
						>
							<option value="all">All assets ({assets.length})</option>
							<option value="linked">Used in runs ({stats.linked})</option>
							<option value="request_only">
								Cost requests only ({stats.requestOnly})
							</option>
							<option value="unused">Unused ({stats.unused})</option>
						</select>
					</label>

					{(query.trim() || usageFilter !== "all") && (
						<Button
							size="sm"
							variant="ghost"
							onClick={() => {
								setQuery("");
								setUsageFilter("all");
							}}
						>
							<X aria-hidden="true" className="size-4" />
							Clear
						</Button>
					)}
				</div>

				{/* Asset grid */}
				{filtered.length === 0 ? (
					<div className="px-5 py-12 text-center text-body text-fg-secondary">
						{assets.length === 0
							? "No photos have been uploaded for the custom design agent yet."
							: "No assets match the current search or filter."}
					</div>
				) : (
					<ul className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
						{filtered.map((asset) => {
							const badge = usageBadge[asset.usage];
							const primaryTitle =
								asset.runs[0]?.title ||
								asset.costRequests[0]?.title ||
								asset.fileName;
							return (
								<li
									key={asset.objectPath}
									className="flex flex-col overflow-hidden rounded-lg border border-line bg-surface transition-colors hover:border-line-strong"
								>
									<button
										type="button"
										onClick={() => setSelected(asset)}
										className="group relative aspect-[4/3] w-full cursor-pointer overflow-hidden bg-subtle text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
									>
										{/* eslint-disable-next-line @next/next/no-img-element -- served from authenticated /api/storage route */}
										<img
											src={asset.url}
											alt={asset.alt}
											loading="lazy"
											className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
										/>
										<span className="absolute inset-s-2.5 top-2.5">
											<Badge variant={badge.variant}>{badge.label}</Badge>
										</span>
									</button>
									<div className="flex flex-1 flex-col gap-2 p-3">
										<div className="flex flex-col gap-0.5">
											<button
												type="button"
												onClick={() => setSelected(asset)}
												className="cursor-pointer truncate text-start font-bold text-fg hover:text-accent-fg"
												title={primaryTitle}
											>
												{primaryTitle}
											</button>
											<span className="text-xs text-fg-tertiary tabular">
												{asset.createdAt
													? dayjs(asset.createdAt).format(
															"D MMM YYYY, HH:mm",
														)
													: "Upload date unknown"}
												{asset.sizeBytes
													? ` · ${formatBytes(asset.sizeBytes)}`
													: ""}
											</span>
										</div>

										<div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-xs">
											<div className="flex flex-wrap gap-1">
												{asset.runs.length > 0 && (
													<Chip>
														{asset.runs.length} run
														{asset.runs.length === 1 ? "" : "s"}
													</Chip>
												)}
												{asset.costRequests.slice(0, 1).map((cr) => (
													<Chip key={cr.id}>{cr.id}</Chip>
												))}
												{asset.usage === "unused" && (
													<span className="text-fg-tertiary">
														Not linked
													</span>
												)}
											</div>
											{asset.usage === "unused" ? (
												<button
													type="button"
													onClick={() => setConfirmDelete(asset)}
													aria-label={`Delete unused photo ${asset.fileName}`}
													className="inline-flex cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-danger-fg hover:bg-danger-subtle"
												>
													<Trash2 className="size-3.5" />
													Delete
												</button>
											) : asset.runs[0] ? (
												<button
													type="button"
													onClick={() => onOpenRun(asset.runs[0].id)}
													className="cursor-pointer font-bold text-accent-fg hover:underline"
												>
													Inspect run
												</button>
											) : null}
										</div>
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</Card>

			{/* Asset inspector drawer */}
			{selected && (
				<Drawer
					title={
						selected.runs[0]?.title ||
						selected.costRequests[0]?.title ||
						selected.fileName
					}
					description={
						<span className="flex flex-wrap items-center gap-2">
							<Badge variant={usageBadge[selected.usage].variant}>
								{usageBadge[selected.usage].label}
							</Badge>
							<span>{selected.fileName}</span>
						</span>
					}
					onClose={() => setSelected(null)}
					footer={
						<>
							<a
								href={selected.url}
								download={selected.fileName}
								className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3 text-body font-bold text-fg no-underline hover:bg-subtle"
							>
								<Download aria-hidden="true" className="size-4" />
								Download photo
							</a>
							<span className="flex-1" />
							{selected.usage === "unused" && (
								<Button
									variant="danger-solid"
									disabled={deleting}
									onClick={() => setConfirmDelete(selected)}
								>
									<Trash2 aria-hidden="true" className="size-4" />
									Delete unused asset
								</Button>
							)}
						</>
					}
				>
					<div className="overflow-hidden rounded-lg border border-line bg-subtle">
						{/* eslint-disable-next-line @next/next/no-img-element -- served from authenticated /api/storage route */}
						<img
							src={selected.url}
							alt={selected.alt}
							className="max-h-96 w-full object-contain"
						/>
					</div>

					<dl className="grid grid-cols-2 gap-3 rounded-md border border-line bg-page p-3.5 text-small">
						<div>
							<dt className="text-overline text-fg-tertiary uppercase">File size</dt>
							<dd className="font-bold text-fg tabular">
								{formatBytes(selected.sizeBytes)}
							</dd>
						</div>
						<div>
							<dt className="text-overline text-fg-tertiary uppercase">Type</dt>
							<dd className="font-bold text-fg">{selected.mimeType}</dd>
						</div>
						<div>
							<dt className="text-overline text-fg-tertiary uppercase">Uploaded</dt>
							<dd className="text-fg tabular">
								{selected.createdAt
									? dayjs(selected.createdAt).format("D MMM YYYY, HH:mm")
									: "Unknown"}
							</dd>
						</div>
						<div>
							<dt className="text-overline text-fg-tertiary uppercase">
								Storage path
							</dt>
							<dd className="truncate font-mono text-xs text-fg-secondary">
								{selected.objectPath}
							</dd>
						</div>
					</dl>

					{/* Linked agent runs */}
					<section aria-labelledby="asset-runs-heading" className="flex flex-col gap-2">
						<h3 id="asset-runs-heading" className="text-h3">
							Agent runs using this photo ({selected.runs.length})
						</h3>
						{selected.runs.length === 0 ? (
							<p className="text-small text-fg-secondary">
								Not attached to any recorded agent run.
							</p>
						) : (
							<ul className="flex flex-col divide-y divide-line rounded-md border border-line bg-surface">
								{selected.runs.map((run) => (
									<li key={run.id}>
										<button
											type="button"
											onClick={() => {
												setSelected(null);
												onOpenRun(run.id);
											}}
											className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-start hover:bg-page"
										>
											<div className="flex min-w-0 flex-col">
												<strong className="truncate text-fg">
													{run.title}
												</strong>
												<span className="text-xs text-fg-tertiary">
													{PROVIDER_INFO[run.provider].label} ·{" "}
													{run.actorName || "Staff"} ·{" "}
													{dayjs(run.createdAt).format(
														"D MMM YYYY, HH:mm",
													)}
												</span>
											</div>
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
										</button>
									</li>
								))}
							</ul>
						)}
					</section>

					{/* Linked cost requests */}
					{selected.costRequests.length > 0 && (
						<section
							aria-labelledby="asset-requests-heading"
							className="flex flex-col gap-2"
						>
							<h3 id="asset-requests-heading" className="text-h3">
								Linked cost requests ({selected.costRequests.length})
							</h3>
							<ul className="flex flex-col gap-2">
								{selected.costRequests.map((cr) => (
									<li
										key={cr.id}
										className="flex items-center justify-between gap-2 rounded-md border border-line bg-page px-3.5 py-2.5"
									>
										<div className="flex min-w-0 flex-col">
											<strong className="truncate text-fg">
												{cr.id} · {cr.title}
											</strong>
											<span className="text-xs text-fg-tertiary">
												{cr.quoteNumber}
											</span>
										</div>
										<LinkButton
											size="sm"
											href={`/cost-requests?request=${encodeURIComponent(cr.id)}`}
										>
											Open
											<ArrowUpRight aria-hidden="true" className="size-3.5" />
										</LinkButton>
									</li>
								))}
							</ul>
						</section>
					)}
				</Drawer>
			)}

			{confirmDelete && (
				<ConfirmDialog
					title="Delete unused asset?"
					confirmLabel={deleting ? "Deleting…" : "Delete asset"}
					busy={deleting}
					onCancel={() => !deleting && setConfirmDelete(null)}
					onConfirm={handleConfirmDelete}
				>
					<p>
						This permanently removes <code>{confirmDelete.fileName}</code> from project
						storage. It isn&apos;t linked to any agent run or cost request.
					</p>
				</ConfirmDialog>
			)}
		</>
	);
}
