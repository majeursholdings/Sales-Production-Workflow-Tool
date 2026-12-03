"use client";

import { Suspense, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, RotateCcw, Upload } from "lucide-react";
import { toast } from "sonner";
import { createSupplierAction, restoreSupplierAction } from "@/app/(dashboard)/suppliers/actions";
import { Button } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import PageTitle from "@/components/layout/pageTitle";
import type { SupplierCatalog } from "@/lib/suppliers";
import SupplierDrawer, { type SupplierDetails } from "./supplierDrawer";
import SupplierImportDrawer from "./supplierImportDrawer";
import SuppliersTable from "./suppliersTable";
import SuppliersTableSkeleton from "./suppliersTableSkeleton";

export type InactiveSupplier = {
	id: string;
	business: string;
	contact: string;
	area: string;
	since: string;
};

export const suppliersTitle = {
	pageTitle: "Suppliers",
	pageDescription:
		"Who we buy each material from. Several suppliers can supply the same material; procurement rates each one per material.",
};

/** The page title (with "Add supplier") and the table both depend on the supplier list, so they live together here. */
export default function SuppliersPageContent({
	catalog,
	inactiveSuppliers,
	today,
	canEdit,
}: {
	catalog: SupplierCatalog;
	inactiveSuppliers: InactiveSupplier[];
	today: string;
	canEdit: boolean;
}) {
	const router = useRouter();
	const [adding, setAdding] = useState(false);
	const [importing, setImporting] = useState(false);
	const [saving, setSaving] = useState(false);
	const [showRemoved, setShowRemoved] = useState(false);
	const [restoringId, setRestoringId] = useState<string | null>(null);

	const inactiveBusinesses = new Set(
		inactiveSuppliers.map((s) => s.business.trim().toLowerCase()),
	);

	const add = async (details: SupplierDetails) => {
		if (saving) return;
		setSaving(true);
		const result = await createSupplierAction(details);
		setSaving(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setAdding(false);
		toast.success(`${details.business} added. Add the materials they supply on their page.`, {
			action: { label: "Open", onClick: () => router.push(`/suppliers/${result.data.id}`) },
		});
	};

	const restore = async (supplier: InactiveSupplier) => {
		if (restoringId) return;
		setRestoringId(supplier.id);
		const result = await restoreSupplierAction(supplier.id);
		setRestoringId(null);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		toast.success(`${supplier.business} restored.`, {
			action: { label: "Open", onClick: () => router.push(`/suppliers/${supplier.id}`) },
		});
	};

	return (
		<>
			<PageTitle
				{...suppliersTitle}
				actions={
					canEdit ? (
						<>
							<Button onClick={() => setImporting(true)}>
								<Upload aria-hidden="true" />
								Import suppliers
							</Button>
							<Button variant="primary" onClick={() => setAdding(true)}>
								<Plus aria-hidden="true" />
								Add supplier
							</Button>
						</>
					) : undefined
				}
			/>
			{/* the table keeps its search, filter, sort and page in the URL, which needs Suspense on a static page */}
			<Suspense fallback={<SuppliersTableSkeleton />}>
				<SuppliersTable
					catalog={catalog}
					today={today}
					canEdit={canEdit}
					onAdd={() => setAdding(true)}
				/>
			</Suspense>

			{canEdit && inactiveSuppliers.length > 0 && (
				<Card className="gap-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							<h2 className="text-h3">
								Removed suppliers ({inactiveSuppliers.length})
							</h2>
							<p className="text-small text-fg-secondary">
								Kept so past purchase orders retain their name. Restore any supplier
								to order from them again.
							</p>
						</div>
						<Button size="sm" onClick={() => setShowRemoved((s) => !s)}>
							{showRemoved ? "Hide removed" : "Show removed"}
						</Button>
					</div>
					{showRemoved && (
						<ul className="divide-y divide-line border-t border-line">
							{inactiveSuppliers.map((s) => (
								<li
									key={s.id}
									className="flex flex-wrap items-center justify-between gap-3 py-3 text-body"
								>
									<span className="flex flex-col">
										<strong className="text-fg">{s.business}</strong>
										<span className="text-small text-fg-tertiary">
											{[s.contact, s.area, `since ${s.since}`]
												.filter(Boolean)
												.join(" · ")}
										</span>
									</span>
									<Button
										size="sm"
										disabled={restoringId === s.id}
										onClick={() => restore(s)}
									>
										<RotateCcw aria-hidden="true" />
										{restoringId === s.id ? "Restoring…" : "Restore"}
									</Button>
								</li>
							))}
						</ul>
					)}
				</Card>
			)}

			{canEdit && adding && (
				<SupplierDrawer
					busy={saving}
					onSave={add}
					onClose={() => {
						if (!saving) setAdding(false);
					}}
				/>
			)}

			{canEdit && importing && (
				<SupplierImportDrawer
					activeSuppliers={catalog.suppliers}
					inactiveBusinesses={inactiveBusinesses}
					onImported={() => setImporting(false)}
					onClose={() => setImporting(false)}
				/>
			)}
		</>
	);
}
