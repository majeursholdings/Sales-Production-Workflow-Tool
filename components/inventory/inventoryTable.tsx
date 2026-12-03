"use client";

import Link from "next/link";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import {
	DataTable,
	ExportMenu,
	IconButton,
	TableState,
	TableToolbar,
	exportRows,
	useTableRows,
	type ColumnDef,
	type ExportColumn,
	type ExportFormat,
} from "@/components/tables";
import {
	PART_CATEGORIES,
	availableOf,
	costLabel,
	costUpdatedLabel,
	shortfallsOf,
	stockFlag,
	type Inventory,
	type Part,
} from "@/lib/inventory";
import { offersFor, type SupplierCatalog } from "@/lib/suppliers";
import PartThumb from "./partThumb";

export const INVENTORY_TABLE_ID = "inventory";

/** A row in the inventory table: the part with the figures the table filters and sorts on. */
export type PartRow = Part & {
	available: number;
	flag: "Out" | "Low" | null;
	/** "low" and/or "short", for the Show filter. */
	flags: string[];
	supplierName: string;
	/** "1 other supplier", "Only supplier", or "" when no supplier is set. */
	supplierNote: string;
	updatedLabel: string;
	searchText: string;
};

export function toPartRows(
	inventory: Inventory,
	catalog: SupplierCatalog,
	today: string,
): PartRow[] {
	const shortSkus = new Set(shortfallsOf(inventory).map((s) => s.sku));
	return inventory.parts
		.map((p) => {
			const flag = stockFlag(p);
			const supplier = catalog.suppliers.find((s) => s.id === p.supplierId);
			const others = offersFor(catalog, p.sku).filter(
				(o) => o.supplier.id !== p.supplierId,
			).length;
			return {
				...p,
				available: availableOf(p),
				flag,
				flags: [flag ? "low" : "", shortSkus.has(p.sku) ? "short" : ""].filter(Boolean),
				supplierName: supplier?.business ?? "No supplier set",
				supplierNote: supplier
					? others
						? `${others} other supplier${others === 1 ? "" : "s"}`
						: "Only supplier"
					: "",
				updatedLabel: costUpdatedLabel(p, today),
				searchText: `${p.name} ${p.sku} ${p.spec}`,
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** The table's columns. Prices and edit controls follow the signed-in role's permissions. */
export function partColumns({
	canViewPrices,
	canViewSuppliers = true,
	canEdit,
	onEdit,
}: {
	canViewPrices: boolean;
	/** False for the production team, who see stock only. */
	canViewSuppliers?: boolean;
	canEdit: boolean;
	onEdit: (part: PartRow) => void;
}): ColumnDef<PartRow>[] {
	let cols: ColumnDef<PartRow>[] = [
		{
			key: "part",
			header: "Part",
			cell: (p) => (
				<span className="flex min-w-56 items-center gap-3">
					<PartThumb part={p} />
					<span className="flex min-w-0 flex-col">
						<strong className="text-fg">{p.name}</strong>
						<span className="text-small text-fg-tertiary">
							{[p.sku, p.category, p.spec].filter(Boolean).join(" · ")}
						</span>
					</span>
				</span>
			),
		},
		{
			key: "supplier",
			header: "Preferred supplier",
			cell: (p) => (
				<span className="flex min-w-40 flex-col">
					{p.supplierId && p.supplierName !== "No supplier set" ? (
						<Link
							href={`/suppliers/${p.supplierId}`}
							className="text-fg no-underline hover:underline"
						>
							{p.supplierName}
						</Link>
					) : (
						<span className="text-fg-secondary">{p.supplierName}</span>
					)}
					{p.supplierNote && (
						<span className="text-small text-fg-tertiary">{p.supplierNote}</span>
					)}
				</span>
			),
		},
		{
			key: "available",
			header: "Available",
			className: "text-end",
			cell: (p) => (
				<span className="flex flex-col items-end">
					<span className="inline-flex items-center gap-2">
						{p.flag && (
							<Badge variant={p.flag === "Out" ? "danger" : "warning"}>
								{p.flag}
							</Badge>
						)}
						<strong className="text-fg tabular">{p.available}</strong>
					</span>
					<span className="text-small whitespace-nowrap text-fg-tertiary">
						{p.inStock} in stock, {p.reserved} reserved
					</span>
				</span>
			),
		},
	];

	if (canViewPrices) {
		cols.push({
			key: "cost",
			header: "Unit cost",
			className: "text-end",
			cell: (p) => (
				<span className="flex flex-col items-end">
					<strong className="text-fg tabular">{costLabel(p.unitCost)}</strong>
					<span className="text-small whitespace-nowrap text-fg-tertiary">
						per {p.unit} · {p.updatedLabel}
					</span>
				</span>
			),
		});
	}

	if (canEdit) {
		cols.push({
			key: "actions",
			header: <span className="sr-only">Actions</span>,
			className: "w-14 text-end",
			cell: (p) => (
				<IconButton
					aria-label={`Edit ${p.name}`}
					title="Edit part"
					onClick={() => onEdit(p)}
				>
					<Pencil aria-hidden="true" />
				</IconButton>
			),
		});
	}

	if (!canViewSuppliers) cols = cols.filter((c) => c.key !== "supplier");
	return cols;
}

export default function InventoryTable({
	data,
	today,
	canViewPrices,
	canViewSuppliers,
	canEdit,
	onAdd,
	onEdit,
}: {
	data: PartRow[];
	today: string;
	canViewPrices: boolean;
	canViewSuppliers: boolean;
	canEdit: boolean;
	onAdd: () => void;
	onEdit: (part: PartRow) => void;
}) {
	const { rows, pagination } = useTableRows({
		tableId: INVENTORY_TABLE_ID,
		data,
		searchFields: ["searchText"],
		filters: [
			{ paramKey: "show", field: "flags", matchMode: "includes" },
			{ paramKey: "category", field: "category" },
		],
		sortOptions: [
			{ value: "available", field: "available", type: "number", direction: "asc" },
			...(canViewPrices
				? [
						{
							value: "cost",
							field: "unitCost" as const,
							type: "number" as const,
							direction: "desc" as const,
						},
					]
				: []),
		],
		rowsPerPage: 10,
	});

	const exportColumns: ExportColumn<PartRow>[] = [
		{ header: "SKU", value: (p) => p.sku },
		{ header: "Part", value: (p) => p.name },
		{ header: "Category", value: (p) => p.category },
		{ header: "Spec", value: (p) => p.spec, skipInPdf: true },
		{ header: "Unit", value: (p) => p.unit },
		...(canViewPrices
			? [
					{
						header: "Unit cost (₦)",
						value: (p: PartRow) => p.unitCost,
						kind: "number" as const,
					},
				]
			: []),
		{ header: "In stock", value: (p) => p.inStock, kind: "number" },
		{ header: "Reserved", value: (p) => p.reserved, kind: "number" },
		{ header: "Available", value: (p) => p.available, kind: "number" },
		{ header: "Reorder level", value: (p) => p.reorderLevel, kind: "number" },
		...(canViewSuppliers
			? [{ header: "Preferred supplier", value: (p: PartRow) => p.supplierName }]
			: []),
	];

	const exportParts = async (format: ExportFormat) => {
		await exportRows(data, exportColumns, {
			format,
			filename: `inventory-${today}`,
			title: "Inventory & parts",
		});
		toast.success(
			canViewPrices
				? `Exported ${data.length} parts with stock and unit costs.`
				: `Exported ${data.length} parts with stock quantities.`,
		);
	};

	const count = (flag: string) => data.filter((p) => p.flags.includes(flag)).length;

	return (
		<DataTable
			tableId={INVENTORY_TABLE_ID}
			columns={partColumns({ canViewPrices, canViewSuppliers, canEdit, onEdit })}
			rows={rows}
			pagination={pagination}
			emptyState={
				data.length === 0 ? (
					<TableState
						kind="empty"
						title="No parts in inventory yet"
						description="Add timber, upholstery, hardware, and finishing materials so they can be used in furniture types, quotes, and purchase orders."
						action={
							canEdit ? (
								<Button variant="primary" onClick={onAdd}>
									<Plus aria-hidden="true" />
									Add part
								</Button>
							) : undefined
						}
					/>
				) : (
					<TableState
						kind="filtered"
						title="No matching parts"
						description="Try a different part name, SKU, or spec, or clear the filters."
					/>
				)
			}
			toolbar={
				<TableToolbar
					search={{ placeholder: "Part name or SKU" }}
					filters={[
						{
							title: "Show",
							paramKey: "show",
							items: [
								{ label: `Low stock (${count("low")})`, value: "low" },
								{
									label: `Short for job cards (${count("short")})`,
									value: "short",
								},
							],
						},
						{
							title: "Category",
							paramKey: "category",
							items: PART_CATEGORIES.map((c) => ({ label: c, value: c })),
						},
					]}
					sortBy={{
						title: "Sort by",
						placeholder: "Name, A to Z",
						items: [
							{ label: "Available, lowest first", value: "available" },
							...(canViewPrices
								? [{ label: "Unit cost, highest first", value: "cost" }]
								: []),
						],
					}}
					actions={<ExportMenu onExport={exportParts} disabled={data.length === 0} />}
				/>
			}
		/>
	);
}
