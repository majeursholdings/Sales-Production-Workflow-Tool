"use client";

import { Suspense, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import {
	approvePurchaseOrderAction,
	createPurchaseOrdersAction,
	deleteDraftPurchaseOrderAction,
	recordDeliveryAction,
	returnPurchaseOrderToDraftAction,
	sendPurchaseOrderAction,
	updateDraftPurchaseOrderAction,
	type UpdateDraftPurchaseOrder,
} from "@/app/(dashboard)/purchase-orders/actions";
import { LinkButton } from "@/components/common/buttons";
import { ConfirmDialog } from "@/components/common/modal";
import PageTitle from "@/components/layout/pageTitle";
import type { CompanyAddress } from "@/lib/companySettings";
import type { Inventory } from "@/lib/inventory";
import {
	APPROVERS_BOTH,
	addWorkingDays,
	draftsFromGroups,
	orderInput,
	skusOnOrder,
	type DeliveryQuality,
	type PurchaseOrder,
} from "@/lib/purchaseOrders";
import { offersFor, plural, type SupplierCatalog } from "@/lib/suppliers";
import PurchaseOrderDrawer from "./purchaseOrderDrawer";
import PurchaseOrdersTable, { toPORows } from "./purchaseOrdersTable";
import PurchaseOrdersTableSkeleton from "./purchaseOrdersTableSkeleton";
import ShortfallSuggestions, {
	shortfallSuggestions,
	suggestionGroups,
} from "./shortfallSuggestions";

export const purchaseOrdersTitle = {
	pageTitle: "Purchase orders",
	pageDescription:
		"What we've ordered from suppliers. Large orders need MD or GM approval before they're sent.",
};

/** Suggestions, the orders table and an order's drawer: all read and change the same orders. */
export default function PurchaseOrdersPageContent({
	orders,
	inventory,
	catalog,
	today,
	userName,
	canEdit,
	canApprove,
	approvalLimit,
	addresses,
	initialPo,
}: {
	orders: PurchaseOrder[];
	inventory: Inventory;
	catalog: SupplierCatalog;
	today: string;
	userName: string;
	canEdit: boolean;
	canApprove: boolean;
	approvalLimit: number;
	addresses: CompanyAddress[];
	initialPo?: string;
}) {
	const [open, setOpen] = useState<string | null>(() =>
		initialPo && orders.some((po) => po.number === initialPo) ? initialPo : null,
	);
	const [deleting, setDeleting] = useState<PurchaseOrder | null>(null);
	const [creatingDrafts, setCreatingDrafts] = useState(false);
	const [busy, setBusy] = useState(false);
	const [deletingBusy, setDeletingBusy] = useState(false);

	const suggestions = shortfallSuggestions(inventory, catalog, skusOnOrder(orders));
	const current = orders.find((po) => po.number === open);
	const supplierOf = (po: PurchaseOrder) => catalog.suppliers.find((s) => s.id === po.supplierId);
	const supplierName = (po: PurchaseOrder) =>
		supplierOf(po)?.business ?? (po.supplierName || "the supplier");

	/** The expected date from the slowest line's lead time with this supplier. */
	const expectedFor = (po: PurchaseOrder) => {
		const lead = Math.max(
			0,
			...po.lines.map(
				(l) =>
					offersFor(catalog, l.sku).find((o) => o.supplier.id === po.supplierId)
						?.leadDays ?? 0,
			),
		);
		return addWorkingDays(today, lead || 5);
	};

	const createDrafts = async () => {
		if (creatingDrafts) return;
		const groups = suggestionGroups(suggestions);
		if (groups.length === 0) return;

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
		toast.success(
			`${plural(result.data.length, "draft order")} created. Check quantities, then send them from each order.`,
		);
	};

	const saveDraft = async (po: PurchaseOrder, input: UpdateDraftPurchaseOrder) => {
		if (busy) return false;
		setBusy(true);
		const result = await updateDraftPurchaseOrderAction(po.number, input);
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return false;
		}
		toast.success(`Saved changes to draft ${po.number}.`);
		return true;
	};

	const send = async (po: PurchaseOrder, expected: string, sendEmail: boolean) => {
		if (busy) return;
		setBusy(true);
		const result = await sendPurchaseOrderAction(po.number, expected, { sendEmail });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setOpen(null);
		if (result.data.status === "approval") {
			toast.success(
				`Sent to ${APPROVERS_BOTH} for approval. ${supplierName(po)} gets it once approved.`,
			);
			return;
		}
		if (result.data.emailError) {
			toast.warning(
				`${po.number} marked as sent, but the email failed: ${result.data.emailError}`,
			);
			return;
		}
		toast.success(
			result.data.emailSent
				? `${po.number} emailed to ${supplierName(po)} (Accounting CC'd).`
				: `${po.number} marked as sent to ${supplierName(po)}.`,
		);
	};

	const approve = async (po: PurchaseOrder, expected: string, sendEmail: boolean) => {
		if (busy) return;
		setBusy(true);
		const result = await approvePurchaseOrderAction(po.number, expected, { sendEmail });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setOpen(null);
		if (result.data.emailError) {
			toast.warning(
				`${po.number} approved and marked as sent, but the email failed: ${result.data.emailError}`,
			);
			return;
		}
		toast.success(
			result.data.emailSent
				? `${po.number} approved and emailed to ${supplierName(po)} (Accounting CC'd).`
				: `${po.number} approved and marked as sent to ${supplierName(po)}.`,
		);
	};

	const returnToDraft = async (po: PurchaseOrder) => {
		if (busy) return;
		setBusy(true);
		const result = await returnPurchaseOrderToDraftAction(po.number);
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setOpen(null);
		toast.success(`${po.number} returned to draft for changes.`);
	};

	const recordDelivery = async (
		po: PurchaseOrder,
		received: Record<string, number>,
		date: string,
		quality: DeliveryQuality,
	) => {
		if (busy) return;
		setBusy(true);
		const result = await recordDeliveryAction(po.number, { received, date, quality });
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setOpen(null);
		toast.success(
			result.data.status === "received"
				? `Delivery recorded on ${po.number}. Everything ordered has arrived and is in stock.`
				: `Delivery recorded on ${po.number}. The rest is still to come.`,
		);
	};

	const remove = async (po: PurchaseOrder) => {
		if (deletingBusy) return;
		setDeletingBusy(true);
		const result = await deleteDraftPurchaseOrderAction(po.number);
		setDeletingBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setDeleting(null);
		setOpen(null);
		toast.success(`Draft ${po.number} deleted.`);
	};

	return (
		<>
			<PageTitle
				{...purchaseOrdersTitle}
				actions={
					canEdit ? (
						<LinkButton variant="primary" href="/purchase-orders/new">
							<Plus aria-hidden="true" />
							New purchase order
						</LinkButton>
					) : undefined
				}
			/>

			{suggestions.length > 0 && (
				<ShortfallSuggestions
					suggestions={suggestions}
					canEdit={canEdit}
					creating={creatingDrafts}
					onCreate={createDrafts}
				/>
			)}

			{/* the table keeps its search, filter, sort and page in the URL, which needs Suspense on a static page */}
			<Suspense fallback={<PurchaseOrdersTableSkeleton />}>
				<PurchaseOrdersTable
					data={toPORows(orders, catalog)}
					today={today}
					canEdit={canEdit}
					onOpen={(po) => setOpen(po.number)}
				/>
			</Suspense>

			{current && (
				<PurchaseOrderDrawer
					key={`${current.number}-${current.status}`}
					po={current}
					supplier={supplierOf(current)}
					today={today}
					defaultExpected={expectedFor(current)}
					canEdit={canEdit}
					canApprove={canApprove}
					approvalLimit={approvalLimit}
					addresses={addresses}
					busy={busy}
					onSaveDraft={(input) => saveDraft(current, input)}
					onSend={(expected, sendEmail) => send(current, expected, sendEmail)}
					onApprove={(expected, sendEmail) => approve(current, expected, sendEmail)}
					onReturnToDraft={() => returnToDraft(current)}
					onRecordDelivery={(received, date, quality) =>
						recordDelivery(current, received, date, quality)
					}
					onDelete={() => setDeleting(current)}
					onClose={() => {
						if (!busy) setOpen(null);
					}}
				/>
			)}

			{deleting && (
				<ConfirmDialog
					title={`Delete draft ${deleting.number}?`}
					confirmLabel="Delete draft"
					busy={deletingBusy}
					onConfirm={() => remove(deleting)}
					onCancel={() => {
						if (!deletingBusy) setDeleting(null);
					}}
				>
					The draft order to {supplierName(deleting)} was never sent. Its parts go back on
					the shortfall list. This can&apos;t be undone.
				</ConfirmDialog>
			)}
		</>
	);
}
