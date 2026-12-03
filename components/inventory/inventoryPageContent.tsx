"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArchiveRestore, CircleAlert, Plus, Upload } from "lucide-react";
import { toast } from "sonner";
import { savePartAction, setPartArchivedAction } from "@/app/(dashboard)/inventory/actions";
import { createPurchaseOrdersAction } from "@/app/(dashboard)/purchase-orders/actions";
import { Button, LinkButton } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { ConfirmDialog } from "@/components/common/modal";
import PageTitle from "@/components/layout/pageTitle";
import {
	costLabel,
	qtyLabel,
	shortfallSentence,
	shortfallsOf,
	suggestOrders,
	type Inventory,
	type OrderGroup,
	type Part,
	type Shortfall,
} from "@/lib/inventory";
import {
	draftsFromGroups,
	orderInput,
	skusOnOrder,
	type PurchaseOrder,
} from "@/lib/purchaseOrders";
import { plural, type SupplierCatalog } from "@/lib/suppliers";
import InventoryTable, { INVENTORY_TABLE_ID, toPartRows } from "./inventoryTable";
import InventoryTableSkeleton from "./inventoryTableSkeleton";
import PartDrawer from "./partDrawer";
import PriceListImportDrawer from "./priceListImportDrawer";
import RaiseOrdersDrawer from "./raiseOrdersDrawer";

export const inventoryTitle = {
	pageTitle: "Inventory & parts",
	pageDescription:
		"Stock and unit costs that feed every quote. Procurement updates materials; Accounting reviews cost changes.",
};

type Drawer =
	| { kind: "add" }
	/** inStockWas: the stock count when the drawer opened, so a delivery received meanwhile isn't overwritten. */
	| { kind: "edit"; sku: string; inStockWas: number }
	| { kind: "raise" }
	| { kind: "import" }
	| null;

/** "2 parts are short for confirmed orders. JC-… (<client>) needs a walnut slab and …" */
function ShortfallCallout({
	parts,
	shortfalls,
	canCreatePO,
	onRaise,
}: {
	parts: Part[];
	shortfalls: Shortfall[];
	canCreatePO: boolean;
	onRaise: () => void;
}) {
	const skus = new Set(shortfalls.map((s) => s.sku));
	const byJob = Map.groupBy(shortfalls, (s) => s.jobCard);

	return (
		<section
			aria-label="Parts short for job cards"
			className="flex flex-wrap items-center gap-3 rounded-lg border border-warning-line bg-warning-subtle px-4 py-3 text-body text-fg"
		>
			<CircleAlert aria-hidden="true" className="size-5 shrink-0 text-warning-fg" />
			<p className="min-w-0 flex-[1_1_320px]">
				<strong>
					{plural(skus.size, "part")} {skus.size === 1 ? "is" : "are"} short for confirmed
					orders.
				</strong>{" "}
				{[...byJob].map(([job, list]) => (
					<span key={job}>
						<Link href={`/work-orders/${job}`} className="text-fg">
							{job}
						</Link>{" "}
						({list[0].client}) needs {shortfallSentence(parts, list)}.{" "}
					</span>
				))}
			</p>
			<LinkButton
				size="sm"
				href={`/inventory?${INVENTORY_TABLE_ID}_show=short`}
				scroll={false}
			>
				View shortfall list
			</LinkButton>
			{canCreatePO && (
				<Button size="sm" variant="primary" onClick={onRaise}>
					Raise purchase orders
				</Button>
			)}
		</section>
	);
}

/** Title actions, the shortfall callout, the parts table and its drawers: all read and change the same parts. */
export default function InventoryPageContent({
	inventory,
	archivedParts,
	orders,
	catalog,
	today,
	userName,
	approvalLimit,
	canEdit,
	canViewPrices,
	canViewSuppliers,
	canCreatePO,
}: {
	inventory: Inventory;
	archivedParts: Part[];
	orders: PurchaseOrder[];
	catalog: SupplierCatalog;
	today: string;
	userName: string;
	approvalLimit: number;
	canEdit: boolean;
	canViewPrices: boolean;
	/** False for the production team, who see stock only. */
	canViewSuppliers: boolean;
	canCreatePO: boolean;
}) {
	const router = useRouter();
	const [drawer, setDrawer] = useState<Drawer>(null);
	const [archiving, setArchiving] = useState<Part | null>(null);
	const [archivingBusy, setArchivingBusy] = useState(false);
	const [creatingDrafts, setCreatingDrafts] = useState(false);
	const [restoringSku, setRestoringSku] = useState<string | null>(null);
	const [showArchived, setShowArchived] = useState(false);

	const { parts } = inventory;
	const shortfalls = shortfallsOf(inventory);
	const rows = toPartRows(inventory, catalog, today);
	const editing = drawer?.kind === "edit" ? parts.find((p) => p.sku === drawer.sku) : undefined;
	const archivedSkus = new Set(archivedParts.map((p) => p.sku.toUpperCase()));
	const takenSkus = new Set([
		...parts.map((p) => p.sku.toUpperCase()),
		...archivedParts.map((p) => p.sku.toUpperCase()),
	]);
	/** Parts already on an order that hasn't fully arrived, so they aren't suggested twice. */
	const onOrder = skusOnOrder(orders);

	const save = async (part: Part, mode: "create" | "edit") => {
		const result = await savePartAction({
			...part,
			mode,
			inStockWas: mode === "edit" && drawer?.kind === "edit" ? drawer.inStockWas : undefined,
		});
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setDrawer(null);
		if (result.data.created) {
			toast.success(
				`${part.name} (${part.sku}) added. It can now be used in furniture types and quotes.`,
			);
		} else if (result.data.costChanged) {
			toast.success(`${part.name} updated. Accounting has been notified of the cost change.`);
		} else {
			toast.success(`${part.name} updated.`);
		}
	};

	const archive = async (part: Part) => {
		if (archivingBusy) return;
		setArchivingBusy(true);
		const result = await setPartArchivedAction(part.sku, true);
		setArchivingBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setArchiving(null);
		toast.success(`${part.name} archived.`, {
			action: {
				label: "Undo",
				onClick: async () => {
					const undo = await setPartArchivedAction(part.sku, false);
					if (!undo.ok) toast.error(undo.message);
				},
			},
		});
	};

	const restore = async (part: Part) => {
		if (restoringSku) return;
		setRestoringSku(part.sku);
		const result = await setPartArchivedAction(part.sku, false);
		setRestoringSku(null);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		toast.success(`${part.name} (${part.sku}) restored to active inventory.`);
	};

	const createDrafts = async (groups: OrderGroup[]) => {
		if (creatingDrafts || groups.length === 0) return;
		setCreatingDrafts(true);
		const drafts = draftsFromGroups(groups, {
			inventory,
			taken: new Set(orders.map((po) => po.number)),
			raisedBy: userName,
			today,
		});
		const result = await createPurchaseOrdersAction(drafts.map((po) => orderInput(po)));
		setCreatingDrafts(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setDrawer(null);
		toast.success(
			`${plural(result.data.length, "draft purchase order")} created. Check them and send from Purchase orders.`,
			{ action: { label: "Open", onClick: () => router.push("/purchase-orders") } },
		);
	};

	return (
		<>
			<PageTitle
				pageTitle={inventoryTitle.pageTitle}
				pageDescription={
					canViewPrices
						? inventoryTitle.pageDescription
						: "Live stock quantities and reservations for confirmed workshop job cards."
				}
				actions={
					canEdit ? (
						<>
							<Button onClick={() => setDrawer({ kind: "import" })}>
								<Upload aria-hidden="true" />
								Import price list
							</Button>
							<Button variant="primary" onClick={() => setDrawer({ kind: "add" })}>
								<Plus aria-hidden="true" />
								Add part
							</Button>
						</>
					) : undefined
				}
			/>

			{shortfalls.length > 0 && (
				<ShortfallCallout
					parts={parts}
					shortfalls={shortfalls}
					canCreatePO={canCreatePO}
					onRaise={() => setDrawer({ kind: "raise" })}
				/>
			)}

			{/* the table keeps its search, filters, sort and page in the URL, which needs Suspense on a static page */}
			<Suspense fallback={<InventoryTableSkeleton />}>
				<InventoryTable
					data={rows}
					today={today}
					canViewPrices={canViewPrices}
					canViewSuppliers={canViewSuppliers}
					canEdit={canEdit}
					onAdd={() => setDrawer({ kind: "add" })}
					onEdit={(p) => setDrawer({ kind: "edit", sku: p.sku, inStockWas: p.inStock })}
				/>
			</Suspense>

			{canEdit && archivedParts.length > 0 && (
				<Card className="gap-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							<h2 className="text-h3">Archived parts ({archivedParts.length})</h2>
							<p className="text-small text-fg-secondary">
								Hidden from quotes and furniture types. Restore any part to use its
								SKU again.
							</p>
						</div>
						<Button size="sm" onClick={() => setShowArchived((s) => !s)}>
							{showArchived ? "Hide archived" : "Show archived"}
						</Button>
					</div>
					{showArchived && (
						<ul className="divide-y divide-line border-t border-line">
							{archivedParts.map((part) => (
								<li
									key={part.sku}
									className="flex flex-wrap items-center justify-between gap-3 py-3 text-body"
								>
									<span className="flex flex-col">
										<strong className="text-fg">{part.name}</strong>
										<span className="text-small text-fg-tertiary">
											{[part.sku, part.category, costLabel(part.unitCost)]
												.filter(Boolean)
												.join(" · ")}
										</span>
									</span>
									<Button
										size="sm"
										disabled={restoringSku === part.sku}
										onClick={() => restore(part)}
									>
										<ArchiveRestore aria-hidden="true" />
										{restoringSku === part.sku ? "Restoring…" : "Restore"}
									</Button>
								</li>
							))}
						</ul>
					)}
				</Card>
			)}

			{canEdit && drawer?.kind === "add" && (
				<PartDrawer
					catalog={catalog}
					takenSkus={takenSkus}
					today={today}
					onSave={save}
					onClose={() => setDrawer(null)}
				/>
			)}

			{canEdit && editing && (
				<PartDrawer
					key={editing.sku}
					part={editing}
					catalog={catalog}
					takenSkus={takenSkus}
					today={today}
					onSave={save}
					onArchive={() => {
						setDrawer(null);
						setArchiving(editing);
					}}
					onClose={() => setDrawer(null)}
				/>
			)}

			{canEdit && drawer?.kind === "import" && (
				<PriceListImportDrawer
					activeParts={parts}
					archivedSkus={archivedSkus}
					catalog={catalog}
					onImported={() => setDrawer(null)}
					onClose={() => setDrawer(null)}
				/>
			)}

			{canCreatePO && drawer?.kind === "raise" && (
				<RaiseOrdersDrawer
					approvalLimit={approvalLimit}
					busy={creatingDrafts}
					groups={suggestOrders(inventory, catalog)
						.map((g) => ({ ...g, lines: g.lines.filter((l) => !onOrder.has(l.sku)) }))
						.filter((g) => g.lines.length > 0)}
					onCreate={createDrafts}
					onClose={() => setDrawer(null)}
				/>
			)}

			{archiving && (
				<ConfirmDialog
					title={`Archive ${archiving.name}?`}
					confirmLabel="Archive part"
					busy={archivingBusy}
					onConfirm={() => archive(archiving)}
					onCancel={() => {
						if (!archivingBusy) setArchiving(null);
					}}
				>
					It won&apos;t be offered when building quotes or furniture types.{" "}
					{archiving.reserved > 0
						? `${qtyLabel(archiving.reserved, archiving.unit)} ${archiving.reserved === 1 ? "is" : "are"} reserved for confirmed job cards; those stay reserved.`
						: "Nothing is reserved against it right now."}
				</ConfirmDialog>
			)}
		</>
	);
}
