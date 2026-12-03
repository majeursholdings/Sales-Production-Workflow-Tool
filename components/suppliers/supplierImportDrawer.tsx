"use client";

import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { toast } from "sonner";
import {
	importSuppliersAction,
	type SupplierImportInput,
} from "@/app/(dashboard)/suppliers/actions";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import type { Supplier } from "@/lib/suppliers";

type ImportRow = SupplierImportInput["rows"][number];

type ParsedPreview = {
	valid: {
		rowNum: number;
		action: "create" | "update";
		row: ImportRow;
	}[];
	issues: { rowNum: number; reason: string }[];
};

const TEMPLATE_CSV = [
	"business,contact_title,contact_first_name,contact_surname,phone,email,street,area,city,state,country,bank,account_number,account_name,notes",
	'"Ogun Timber Mills",Mr,Tunde,Adeyemi,08031234567,sales@oguntimber.ng,"12 Abeokuta Expressway",Sango-Ota,Ota,Ogun,NG,"Access Bank",0123456789,"Ogun Timber Mills Ltd","Kiln-dried hardwood, 5-day lead time"',
].join("\n");

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,8}$/i;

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

function splitContact(full: string): { firstName: string; surname: string } {
	const parts = full.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return { firstName: "", surname: "" };
	if (parts.length === 1) return { firstName: parts[0], surname: "" };
	return { firstName: parts[0], surname: parts.slice(1).join(" ") };
}

function parseSuppliersCsv(
	text: string,
	activeSuppliers: Supplier[],
	inactiveBusinesses: Set<string>,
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

	const idxBusiness = col(
		"business",
		"businessname",
		"supplier",
		"suppliername",
		"company",
		"name",
	);
	if (idxBusiness === -1) {
		return {
			valid: [],
			issues: [{ rowNum: 1, reason: 'Header row must include a "business" column.' }],
		};
	}

	const idxContact = col("contact", "contactname", "contactperson");
	const idxTitle = col("contacttitle", "title");
	const idxFirst = col("contactfirstname", "firstname");
	const idxSurname = col("contactsurname", "surname", "lastname");
	const idxPhone = col("phone", "phonenumber", "tel", "mobile");
	const idxEmail = col("email", "emailaddress");
	const idxAddress = col("address", "fulladdress");
	const idxStreet = col("street", "streetaddress");
	const idxArea = col("area", "neighbourhood", "neighborhood");
	const idxCity = col("city", "town");
	const idxState = col("state", "region", "province");
	const idxCountry = col("country", "countrycode");
	const idxBank = col("bank", "bankname");
	const idxAccNum = col("accountnumber", "nuban", "accountno");
	const idxAccName = col("accountname");
	const idxNotes = col("notes", "terms", "termsandnotes");

	const cell = (cells: string[], idx: number) => (idx >= 0 ? (cells[idx] ?? "").trim() : "");
	const activeByBusiness = new Set(activeSuppliers.map((s) => s.business.trim().toLowerCase()));

	const valid: ParsedPreview["valid"] = [];
	const issues: ParsedPreview["issues"] = [];

	for (let i = 1; i < matrix.length; i++) {
		const cells = matrix[i];
		const rowNum = i + 1;
		const business = cell(cells, idxBusiness);

		if (business.length < 2) {
			issues.push({ rowNum, reason: "Business name must be at least 2 characters." });
			continue;
		}
		if (business.length > 120) {
			issues.push({
				rowNum,
				reason: `"${business.slice(0, 30)}…": business name is too long.`,
			});
			continue;
		}
		if (inactiveBusinesses.has(business.toLowerCase())) {
			issues.push({
				rowNum,
				reason: `"${business}" is in Removed suppliers (restore it first to update).`,
			});
			continue;
		}

		const email = cell(cells, idxEmail);
		if (email && !EMAIL_RE.test(email)) {
			issues.push({ rowNum, reason: `${business}: "${email}" isn't a valid email address.` });
			continue;
		}

		const accountNumber = cell(cells, idxAccNum).replace(/\s+/g, "");
		if (accountNumber && !/^\d{10}$/.test(accountNumber)) {
			issues.push({
				rowNum,
				reason: `${business}: account_number must be 10 digits (NUBAN).`,
			});
			continue;
		}

		const rawFirst = cell(cells, idxFirst);
		const rawSurname = cell(cells, idxSurname);
		const fallbackContact =
			!rawFirst && !rawSurname ? splitContact(cell(cells, idxContact)) : null;

		const rawCountry = cell(cells, idxCountry).toUpperCase();
		const country = rawCountry.length === 2 ? rawCountry : rawCountry === "NIGERIA" ? "NG" : "";

		const row: ImportRow = {
			business,
			contactTitle: cell(cells, idxTitle),
			contactFirstName: rawFirst || fallbackContact?.firstName || "",
			contactSurname: rawSurname || fallbackContact?.surname || "",
			phone: cell(cells, idxPhone),
			email,
			address: cell(cells, idxAddress),
			street: cell(cells, idxStreet),
			area: cell(cells, idxArea),
			city: cell(cells, idxCity),
			state: cell(cells, idxState),
			country,
			bank: cell(cells, idxBank),
			accountNumber,
			accountName: cell(cells, idxAccName),
			notes: cell(cells, idxNotes),
		};

		valid.push({
			rowNum,
			action: activeByBusiness.has(business.toLowerCase()) ? "update" : "create",
			row,
		});
	}

	return { valid, issues };
}

export default function SupplierImportDrawer({
	activeSuppliers,
	inactiveBusinesses,
	onImported,
	onClose,
}: {
	activeSuppliers: Supplier[];
	inactiveBusinesses: Set<string>;
	onImported: () => void;
	onClose: () => void;
}) {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [fileName, setFileName] = useState<string | null>(null);
	const [preview, setPreview] = useState<ParsedPreview | null>(null);
	const [submitting, setSubmitting] = useState(false);

	const downloadTemplate = () => {
		const blob = new Blob([TEMPLATE_CSV], { type: "text/csv;charset=utf-8;" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = "suppliers-import-template.csv";
		a.click();
		URL.revokeObjectURL(url);
	};

	const handleFile = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > 2 * 1024 * 1024) {
			toast.error("Suppliers CSV must be under 2 MB.");
			return;
		}
		const text = await file.text();
		setFileName(file.name);
		setPreview(parseSuppliersCsv(text, activeSuppliers, inactiveBusinesses));
	};

	const runImport = async () => {
		if (!preview || preview.valid.length === 0 || submitting) return;
		setSubmitting(true);
		const res = await importSuppliersAction({
			rows: preview.valid.map((v) => v.row),
		});
		setSubmitting(false);
		if (!res.ok) {
			toast.error(res.message);
			return;
		}
		const { created, updated, bankChanges } = res.data;
		toast.success(
			`Imported suppliers: ${created} added, ${updated} updated.${bankChanges > 0 ? ` Flagged ${bankChanges} bank ${bankChanges === 1 ? "change" : "changes"} to Accounting.` : ""}`,
		);
		onImported();
	};

	const creates = preview?.valid.filter((v) => v.action === "create").length ?? 0;
	const updates = preview?.valid.filter((v) => v.action === "update").length ?? 0;

	return (
		<Drawer
			title="Import suppliers"
			description="Upload a CSV to add new suppliers or update existing supplier contacts, addresses, and bank details."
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
								? `Import ${preview.valid.length} ${preview.valid.length === 1 ? "supplier" : "suppliers"}`
								: "Import"}
					</Button>
				</>
			}
		>
			<div className="flex flex-col gap-5">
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
						{fileName ?? "Choose a suppliers CSV file"}
					</p>
					<p className="text-small text-fg-secondary">
						Required column: <code>business</code>. Optional: <code>contact</code> (or{" "}
						<code>contact_first_name</code> + <code>contact_surname</code>),{" "}
						<code>phone</code>, <code>email</code>, <code>street</code>,{" "}
						<code>area</code>, <code>city</code>, <code>state</code>, <code>bank</code>,{" "}
						<code>account_number</code>, <code>account_name</code>, <code>notes</code>.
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
							<Badge variant="success">{creates} new</Badge>
							<Badge variant="info">{updates} updates</Badge>
							{preview.issues.length > 0 && (
								<Badge variant="warning">{preview.issues.length} skipped</Badge>
							)}
						</div>

						{preview.valid.length > 0 && (
							<div className="max-h-60 overflow-y-auto rounded-md border border-line">
								<ul className="divide-y divide-line text-small">
									{preview.valid.slice(0, 50).map((item) => {
										const contact = [
											item.row.contactFirstName,
											item.row.contactSurname,
										]
											.filter(Boolean)
											.join(" ");
										const meta = [
											contact,
											item.row.area || item.row.city || item.row.state,
											item.row.phone,
										]
											.filter(Boolean)
											.join(" · ");
										return (
											<li
												key={`${item.rowNum}-${item.row.business}`}
												className="flex items-center justify-between gap-3 px-3 py-2"
											>
												<span className="min-w-0 truncate">
													<strong className="text-fg">
														{item.row.business}
													</strong>
													{meta ? (
														<span className="text-fg-secondary">
															{" "}
															· {meta}
														</span>
													) : null}
												</span>
												<Badge
													variant={
														item.action === "create"
															? "success"
															: "info"
													}
												>
													{item.action === "create" ? "New" : "Update"}
												</Badge>
											</li>
										);
									})}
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
