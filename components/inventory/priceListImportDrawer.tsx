"use client";

import { useId, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import {
	importPriceListAction,
	type PriceListImportInput,
} from "@/app/(dashboard)/inventory/actions";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import { FormField } from "@/components/forms";
import { costLabel, PART_CATEGORIES, type Part, type PartCategory } from "@/lib/inventory";
import type { SupplierCatalog } from "@/lib/suppliers";

type ImportRow = PriceListImportInput["rows"][number];

type ParsedPreview = {
	valid: {
		rowNum: number;
		action: "update" | "create";
		oldCost?: number;
		row: ImportRow;
	}[];
	issues: { rowNum: number; reason: string }[];
};

const TEMPLATE_CSV = [
	"sku,name,category,unit,spec,unit_cost,in_stock,reorder_level,supplier_id,notes",
	'TMB-WAL-01,"Walnut slab",Timber,slab,"2 inch kiln-dried",98000,10,4,,',
].join("\n");

/** Minimal RFC-4180 CSV parser supporting quoted commas and escaped quotes. */
function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let inQuotes = false;

	const src = text
		.replace(/^\uFEFF/, "")
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n");
	for (let i = 0; i < src.length; i++) {
		const ch = src[i];
		if (inQuotes) {
			if (ch === '"' && src[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') {
				inQuotes = false;
			} else {
				cell += ch;
			}
		} else if (ch === '"') {
			inQuotes = true;
		} else if (ch === ",") {
			row.push(cell.trim());
			cell = "";
		} else if (ch === "\n") {
			row.push(cell.trim());
			if (row.some((c) => c !== "")) rows.push(row);
			row = [];
			cell = "";
		} else {
			cell += ch;
		}
	}
	row.push(cell.trim());
	if (row.some((c) => c !== "")) rows.push(row);
	return rows;
}

const normalizeHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

const parseNum = (v: string | undefined) => {
	const cleaned = String(v ?? "")
		.replace(/[₦,\s]/g, "")
		.trim();
	if (!cleaned) return undefined;
	const n = Number(cleaned);
	return Number.isFinite(n) ? n : NaN;
};

const matchCategory = (raw: string | undefined): PartCategory | undefined => {
	if (!raw) return undefined;
	const lower = raw.trim().toLowerCase();
	return PART_CATEGORIES.find((c) => c.toLowerCase() === lower);
};

function parsePriceListCsv(
	text: string,
	activeParts: Part[],
	archivedSkus: Set<string>,
): ParsedPreview {
	const matrix = parseCsv(text);
	if (matrix.length < 2) {
		return {
			valid: [],
			issues: [
				{ rowNum: 1, reason: "CSV must include a header row and at least one data row." },
			],
		};
	}

	const headers = matrix[0].map(normalizeHeader);
	const col = (...names: string[]) => headers.findIndex((h) => names.includes(h));

	const idxSku = col("sku", "partcode", "code");
	const idxCost = col("unitcost", "cost", "price");
	if (idxSku === -1 || idxCost === -1) {
		return {
			valid: [],
			issues: [
				{ rowNum: 1, reason: 'Header row must include "sku" and "unit_cost" columns.' },
			],
		};
	}

	const idxName = col("name", "part", "partname");
	const idxCategory = col("category");
	const idxUnit = col("unit");
	const idxSpec = col("spec", "specification");
	const idxStock = col("instock", "stock", "qty");
	const idxReorder = col("reorderlevel", "reorder");
	const idxSupplier = col("supplierid", "supplier");
	const idxNotes = col("notes", "note");

	const bySku = new Map(activeParts.map((p) => [p.sku.toUpperCase(), p]));
	const valid: ParsedPreview["valid"] = [];
	const issues: ParsedPreview["issues"] = [];

	for (let i = 1; i < matrix.length; i++) {
		const cells = matrix[i];
		const rowNum = i + 1;
		const sku = (cells[idxSku] ?? "").trim().toUpperCase();
		const unitCost = parseNum(cells[idxCost]);

		if (!/^[A-Z0-9-]{3,20}$/.test(sku)) {
			issues.push({ rowNum, reason: `Invalid SKU "${sku || "(blank)"}".` });
			continue;
		}
		if (unitCost === undefined || Number.isNaN(unitCost) || unitCost <= 0) {
			issues.push({ rowNum, reason: `${sku}: unit_cost must be a number above 0.` });
			continue;
		}
		if (archivedSkus.has(sku)) {
			issues.push({
				rowNum,
				reason: `${sku}: belongs to an archived part (restore it first).`,
			});
			continue;
		}

		const name = idxName >= 0 ? cells[idxName]?.trim() || undefined : undefined;
		const categoryRaw = idxCategory >= 0 ? cells[idxCategory]?.trim() : undefined;
		const category = matchCategory(categoryRaw);
		const unit = idxUnit >= 0 ? cells[idxUnit]?.trim() || undefined : undefined;
		const spec = idxSpec >= 0 ? cells[idxSpec]?.trim() : undefined;
		const inStock = idxStock >= 0 ? parseNum(cells[idxStock]) : undefined;
		const reorderLevel = idxReorder >= 0 ? parseNum(cells[idxReorder]) : undefined;
		const supplierId = idxSupplier >= 0 ? cells[idxSupplier]?.trim() || undefined : undefined;
		const notes = idxNotes >= 0 ? cells[idxNotes]?.trim() : undefined;

		if (inStock !== undefined && (Number.isNaN(inStock) || inStock < 0)) {
			issues.push({ rowNum, reason: `${sku}: in_stock must be 0 or higher.` });
			continue;
		}
		if (reorderLevel !== undefined && (Number.isNaN(reorderLevel) || reorderLevel < 0)) {
			issues.push({ rowNum, reason: `${sku}: reorder_level must be 0 or higher.` });
			continue;
		}

		const existing = bySku.get(sku);
		if (existing) {
			valid.push({
				rowNum,
				action: "update",
				oldCost: existing.unitCost,
				row: {
					sku,
					name,
					spec,
					unitCost,
					inStock,
					reorderLevel,
					supplierId,
					notes,
				},
			});
		} else {
			if (!name || !category || !unit) {
				issues.push({
					rowNum,
					reason: `${sku}: new parts require name, valid category (${PART_CATEGORIES.join(", ")}), and unit.`,
				});
				continue;
			}
			valid.push({
				rowNum,
				action: "create",
				row: {
					sku,
					name,
					category,
					unit,
					spec,
					unitCost,
					inStock,
					reorderLevel,
					supplierId,
					notes,
				},
			});
		}
	}

	return { valid, issues };
}

export default function PriceListImportDrawer({
	activeParts,
	archivedSkus,
	catalog,
	onImported,
	onClose,
}: {
	activeParts: Part[];
	archivedSkus: Set<string>;
	catalog: SupplierCatalog;
	onImported: () => void;
	onClose: () => void;
}) {
	const formId = useId();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [fileName, setFileName] = useState<string | null>(null);
	const [preview, setPreview] = useState<ParsedPreview | null>(null);
	const [submitting, setSubmitting] = useState(false);

	const { control, register, getValues, setValue, formState } = useForm<{
		defaultSupplierId: string;
	}>({
		defaultValues: { defaultSupplierId: "" },
	});
	const defaultSupplierId = useWatch({ control, name: "defaultSupplierId" }) ?? "";

	const downloadTemplate = () => {
		const blob = new Blob([TEMPLATE_CSV], { type: "text/csv;charset=utf-8;" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = "inventory-price-list-template.csv";
		a.click();
		URL.revokeObjectURL(url);
	};

	const handleFile = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > 2 * 1024 * 1024) {
			toast.error("Price list CSV must be under 2 MB.");
			return;
		}
		const text = await file.text();
		setFileName(file.name);
		setPreview(parsePriceListCsv(text, activeParts, archivedSkus));
	};

	const runImport = async () => {
		if (!preview || preview.valid.length === 0 || submitting) return;
		setSubmitting(true);
		const res = await importPriceListAction({
			defaultSupplierId,
			rows: preview.valid.map((v) => v.row),
		});
		setSubmitting(false);
		if (!res.ok) {
			toast.error(res.message);
			return;
		}
		const { updated, created, costChanges } = res.data;
		toast.success(
			`Imported price list: ${updated} updated, ${created} added.${costChanges > 0 ? " Accounting has been notified of the cost changes." : ""}`,
		);
		onImported();
	};

	const updates = preview?.valid.filter((v) => v.action === "update").length ?? 0;
	const creates = preview?.valid.filter((v) => v.action === "create").length ?? 0;

	return (
		<Drawer
			title="Import supplier price list"
			description="Upload a CSV to update existing part unit costs or add new parts in bulk."
			onClose={() => {
				if (!submitting) onClose();
			}}
			footer={
				<>
					<Button
						variant="ghost"
						size="sm"
						onClick={downloadTemplate}
						disabled={submitting}
					>
						<Download aria-hidden="true" />
						Download template
					</Button>
					<span className="flex-1" />
					<Button onClick={onClose} disabled={submitting}>
						Cancel
					</Button>
					<Button
						variant="primary"
						disabled={!preview || preview.valid.length === 0 || submitting}
						onClick={runImport}
					>
						{submitting
							? "Importing…"
							: preview && preview.valid.length > 0
								? `Import ${preview.valid.length} ${preview.valid.length === 1 ? "row" : "rows"}`
								: "Import"}
					</Button>
				</>
			}
		>
			<div className="flex flex-col gap-5">
				<FormField
					field={{
						id: `${formId}-defaultSupplierId`,
						name: "defaultSupplierId",
						type: "select",
						label: "Default supplier (optional)",
						placeholder: "Use supplier_id column or leave unchanged",
						description:
							"Applied to rows without a supplier_id column and synced to their supplier catalogue.",
						options: catalog.suppliers.map((s) => ({ label: s.business, value: s.id })),
					}}
					register={register}
					control={control}
					getValues={getValues}
					setValue={setValue}
					errors={formState.errors}
					hideRequiredMark
				/>

				<div className="flex flex-col gap-2 rounded-lg border border-dashed border-line bg-subtle p-5 text-center">
					<input
						ref={fileInputRef}
						type="file"
						accept=".csv,text/csv"
						className="hidden"
						onChange={(e) => {
							handleFile(e.target.files?.[0]);
							e.target.value = "";
						}}
					/>
					<p className="text-body font-medium text-fg">
						{fileName ?? "Choose a CSV price list"}
					</p>
					<p className="text-small text-fg-secondary">
						Required columns: <code>sku</code> and <code>unit_cost</code>. New SKUs also
						need <code>name</code>, <code>category</code>, and <code>unit</code>.
					</p>
					<div className="pt-1">
						<Button
							size="sm"
							disabled={submitting}
							onClick={() => fileInputRef.current?.click()}
						>
							<Upload aria-hidden="true" />
							{fileName ? "Choose another CSV" : "Select CSV file"}
						</Button>
					</div>
				</div>

				{preview && (
					<div className="flex flex-col gap-3">
						<div className="flex flex-wrap items-center gap-2 text-small">
							<Badge variant="info">{updates} cost updates</Badge>
							<Badge variant="success">{creates} new parts</Badge>
							{preview.issues.length > 0 && (
								<Badge variant="warning">{preview.issues.length} skipped</Badge>
							)}
						</div>

						{preview.valid.length > 0 && (
							<div className="max-h-56 overflow-y-auto rounded-md border border-line">
								<ul className="divide-y divide-line text-small">
									{preview.valid.slice(0, 50).map((item) => (
										<li
											key={`${item.rowNum}-${item.row.sku}`}
											className="flex items-center justify-between gap-3 px-3 py-2"
										>
											<span className="min-w-0 truncate">
												<strong className="text-fg">{item.row.sku}</strong>
												{item.row.name ? ` · ${item.row.name}` : ""}
											</span>
											<span className="whitespace-nowrap text-fg-secondary tabular">
												{item.action === "update" &&
												item.oldCost !== undefined
													? `${costLabel(item.oldCost)} → ${costLabel(item.row.unitCost)}`
													: `New · ${costLabel(item.row.unitCost)}`}
											</span>
										</li>
									))}
									{preview.valid.length > 50 && (
										<li className="px-3 py-2 text-fg-tertiary">
											…and {preview.valid.length - 50} more rows
										</li>
									)}
								</ul>
							</div>
						)}

						{preview.issues.length > 0 && (
							<div
								role="alert"
								className="rounded-md border border-warning-line bg-warning-subtle p-3 text-small text-fg"
							>
								<strong>Rows skipped:</strong>
								<ul className="mt-1 list-disc ps-5">
									{preview.issues.slice(0, 10).map((issue, idx) => (
										<li key={`${issue.rowNum}-${idx}`}>
											Row {issue.rowNum}: {issue.reason}
										</li>
									))}
									{preview.issues.length > 10 && (
										<li>…and {preview.issues.length - 10} more</li>
									)}
								</ul>
							</div>
						)}
					</div>
				)}
			</div>
		</Drawer>
	);
}
