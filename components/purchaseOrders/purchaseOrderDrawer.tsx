"use client";

import { useId, useState } from "react";
import Link from "next/link";
import dayjs from "dayjs";
import { Download, MessageCircle, Phone, Trash2 } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import type { UpdateDraftPurchaseOrder } from "@/app/(dashboard)/purchase-orders/actions";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import { FormField } from "@/components/forms";
import type { FormFieldConfig } from "@/components/forms/types";
import PartThumb from "@/components/inventory/partThumb";
import { DataTable, IconButton, IconLink, type ColumnDef } from "@/components/tables";
import type { CompanyAddress } from "@/lib/companySettings";
import { formatNaira } from "@/lib/currency";
import {
	APPROVERS,
	PAYMENT_TERMS,
	PO_STATUS,
	deliverToOptions,
	money,
	needsApproval,
	poDate,
	poTotal,
	unitQty,
	type DeliveryQuality,
	type POLine,
	type PurchaseOrder,
} from "@/lib/purchaseOrders";
import type { Supplier } from "@/lib/suppliers";
import { downloadPurchaseOrderPdf } from "./purchaseOrderPdf";

const QUALITY: DeliveryQuality[] = ["As ordered", "Minor issues", "Rejected some"];

type LineRow = POLine & { id: string };
type FormValues = Record<string, string | boolean>;

const nowKey = (sku: string) => `now:${sku}`;
const qtyKey = (sku: string) => `qty:${sku}`;
const costKey = (sku: string) => `cost:${sku}`;

const parseQty = (v: unknown) => {
	const cleaned = String(v ?? "")
		.replace(/,/g, "")
		.trim();
	if (!cleaned) return 0;
	const n = Number(cleaned);
	return Number.isFinite(n) && n >= 0 ? n : NaN;
};

const lineColumns: ColumnDef<LineRow>[] = [
	{
		key: "part",
		header: "Part",
		cell: (l) => (
			<span className="flex min-w-40 items-center gap-3">
				<PartThumb part={l} />
				<span className="flex flex-col">
					<strong className="text-fg">{l.name}</strong>
					<span className="text-small text-fg-tertiary">{l.sku}</span>
				</span>
			</span>
		),
	},
	{
		key: "ordered",
		header: "Ordered",
		className: "text-end whitespace-nowrap tabular",
		cell: (l) => unitQty(l.ordered, l.unit),
	},
	{
		key: "received",
		header: "Received",
		className: "text-end whitespace-nowrap tabular",
		cell: (l) => <strong className="text-fg">{unitQty(l.received, l.unit)}</strong>,
	},
	{
		key: "unitCost",
		header: "Unit cost",
		className: "text-end whitespace-nowrap tabular",
		cell: (l) => money(l.unitCost),
	},
	{
		key: "line",
		header: "Line",
		className: "text-end whitespace-nowrap tabular",
		cell: (l) => <strong className="text-fg">{money(l.ordered * l.unitCost)}</strong>,
	},
];

/** One purchase order: view details, edit drafts, send/approve/return, or record a delivery. */
export default function PurchaseOrderDrawer({
	po,
	supplier,
	today,
	defaultExpected,
	canEdit,
	canApprove,
	approvalLimit,
	addresses,
	busy,
	onSaveDraft,
	onSend,
	onApprove,
	onReturnToDraft,
	onRecordDelivery,
	onDelete,
	onClose,
}: {
	po: PurchaseOrder;
	supplier: Supplier | undefined;
	today: string;
	defaultExpected: string;
	canEdit: boolean;
	/** MD and GM can approve orders over the limit. */
	canApprove: boolean;
	approvalLimit: number;
	addresses: CompanyAddress[];
	busy: boolean;
	onSaveDraft: (input: UpdateDraftPurchaseOrder) => Promise<boolean>;
	onSend: (expected: string, sendEmail: boolean) => Promise<void>;
	onApprove: (expected: string, sendEmail: boolean) => Promise<void>;
	onReturnToDraft: () => Promise<void>;
	onRecordDelivery: (
		received: Record<string, number>,
		date: string,
		quality: DeliveryQuality,
	) => Promise<void>;
	onDelete: () => void;
	onClose: () => void;
}) {
	const formId = useId();
	const isDraftEditable = po.status === "draft" && canEdit;
	const receivable = (po.status === "sent" || po.status === "part") && canEdit;
	const [downloading, setDownloading] = useState(false);

	const deliverChoices = (() => {
		const base = deliverToOptions(addresses);
		return po.deliverTo && !base.includes(po.deliverTo) ? [po.deliverTo, ...base] : base;
	})();
	const termsChoices =
		po.paymentTerms && !PAYMENT_TERMS.includes(po.paymentTerms)
			? [po.paymentTerms, ...PAYMENT_TERMS]
			: PAYMENT_TERMS;

	const initialExpected = po.expected ?? defaultExpected;
	const hasSupplierEmail = !!supplier?.email?.trim();

	const { control, register, getValues, setValue, handleSubmit, formState } = useForm<FormValues>(
		{
			mode: "onTouched",
			defaultValues: {
				// Draft edit fields
				...Object.fromEntries(
					po.lines.flatMap((l) => [
						[qtyKey(l.sku), String(l.ordered)],
						[costKey(l.sku), String(l.unitCost)],
					]),
				),
				expected: dayjs(initialExpected).toISOString(),
				deliverTo: po.deliverTo || deliverChoices[0],
				paymentTerms: po.paymentTerms || termsChoices[0],
				note: po.note,
				sendEmail: hasSupplierEmail,
				// Delivery fields
				...Object.fromEntries(
					po.lines.map((l) => [
						nowKey(l.sku),
						String(Math.max(0, Number((l.ordered - l.received).toFixed(2)))),
					]),
				),
				date: dayjs(today).toISOString(),
				quality: QUALITY[0],
			},
		},
	);
	const values = useWatch({ control }) as FormValues;

	const draftLines = po.lines.map((l) => ({
		sku: l.sku,
		name: l.name,
		unit: l.unit,
		ordered: parseQty(values[qtyKey(l.sku)]) || 0,
		unitCost: parseQty(values[costKey(l.sku)]) || 0,
	}));
	const displayTotal = isDraftEditable
		? draftLines.reduce((sum, l) => sum + l.ordered * l.unitCost, 0)
		: poTotal(po);
	const willNeedApproval = needsApproval(displayTotal, approvalLimit);

	const nothingReceived = po.lines.every((l) => {
		const n = parseQty(values[nowKey(l.sku)]);
		return Number.isNaN(n) || n <= 0;
	});

	const field = (config: FormFieldConfig) => (
		<FormField
			key={config.name}
			field={{ ...config, id: `${formId}-${config.name}` }}
			register={register}
			control={control}
			getValues={getValues}
			setValue={setValue}
			errors={formState.errors}
			hideRequiredMark
		/>
	);

	const buildDraftPayload = (v: FormValues): UpdateDraftPurchaseOrder => ({
		lines: po.lines.map((l) => ({
			sku: l.sku,
			name: l.name,
			unit: l.unit,
			ordered: parseQty(v[qtyKey(l.sku)]),
			unitCost: parseQty(v[costKey(l.sku)]),
		})),
		expected: v.expected ? dayjs(String(v.expected)).format("YYYY-MM-DD") : null,
		deliverTo: String(v.deliverTo || deliverChoices[0]),
		paymentTerms: String(v.paymentTerms || termsChoices[0]),
		note: String(v.note ?? "").trim(),
	});

	const handleSaveDraft = handleSubmit(async (v) => {
		if (busy) return;
		await onSaveDraft(buildDraftPayload(v));
	});

	const handleSendDraft = handleSubmit(async (v) => {
		if (busy) return;
		if (formState.isDirty) {
			const saved = await onSaveDraft(buildDraftPayload(v));
			if (!saved) return;
		}
		const exp = v.expected ? dayjs(String(v.expected)).format("YYYY-MM-DD") : defaultExpected;
		await onSend(exp, Boolean(v.sendEmail) && hasSupplierEmail);
	});

	const draftColumns: ColumnDef<LineRow>[] = [
		{
			key: "part",
			header: "Part",
			cell: (l) => (
				<span className="flex min-w-36 items-center gap-3">
					<PartThumb part={l} />
					<span className="flex flex-col">
						<strong className="text-fg">{l.name}</strong>
						<span className="text-small text-fg-tertiary">{l.sku}</span>
					</span>
				</span>
			),
		},
		{
			key: "ordered",
			header: "Qty",
			className: "w-28",
			cell: (l) =>
				field({
					name: qtyKey(l.sku),
					type: "text",
					label: `${l.name} quantity`,
					hideLabel: true,
					inputMode: "decimal",
					className: "[&_input]:text-end",
					validation: {
						validate: (v: string) => {
							const n = parseQty(v);
							return (!Number.isNaN(n) && n > 0) || "Enter > 0";
						},
					},
				}),
		},
		{
			key: "unitCost",
			header: "Unit cost (₦)",
			className: "w-36",
			cell: (l) =>
				field({
					name: costKey(l.sku),
					type: "text",
					label: `${l.name} unit cost`,
					hideLabel: true,
					inputMode: "decimal",
					className: "[&_input]:text-end",
					validation: {
						validate: (v: string) => {
							const n = parseQty(v);
							return (!Number.isNaN(n) && n >= 0) || "Enter 0+";
						},
					},
				}),
		},
		{
			key: "line",
			header: "Line",
			className: "text-end whitespace-nowrap tabular",
			cell: (l) => {
				const qty = parseQty(values[qtyKey(l.sku)]) || 0;
				const cost = parseQty(values[costKey(l.sku)]) || 0;
				return <strong className="text-fg">{money(qty * cost)}</strong>;
			},
		},
	];

	const digits = supplier?.phone.replace(/\D/g, "") ?? "";
	const status = PO_STATUS[po.status];
	const supplierDisplay = supplier?.business ?? (po.supplierName || "Unknown supplier");

	return (
		<Drawer
			title={
				<span className="flex flex-col gap-1">
					<span className="text-small font-normal text-fg-tertiary">{po.number}</span>
					<span className="flex flex-wrap items-center gap-2">
						{supplierDisplay}
						<Badge variant={status.tone}>{status.label}</Badge>
					</span>
				</span>
			}
			description={
				<>
					Raised by {po.raisedBy} · {poDate(po.date)} ·{" "}
					{po.jobCard ? (
						<>
							For <Link href={`/work-orders/${po.jobCard}`}>{po.jobCard}</Link>
							{po.client ? ` (${po.client})` : ""}
						</>
					) : (
						"Restock"
					)}
				</>
			}
			onClose={onClose}
			footer={
				<>
					<IconButton
						aria-label={`Download ${po.number} as PDF`}
						title="Download PDF"
						disabled={downloading || busy}
						onClick={async () => {
							setDownloading(true);
							try {
								await downloadPurchaseOrderPdf(po, supplier);
							} finally {
								setDownloading(false);
							}
						}}
					>
						<Download aria-hidden="true" />
					</IconButton>
					{isDraftEditable && (
						<IconButton
							danger
							aria-label={`Delete draft ${po.number}`}
							title="Delete draft"
							disabled={busy}
							onClick={onDelete}
						>
							<Trash2 aria-hidden="true" />
						</IconButton>
					)}
					<span className="flex-1" />
					<Button onClick={onClose} disabled={busy}>
						Close
					</Button>
					{isDraftEditable && formState.isDirty && (
						<Button disabled={busy} onClick={handleSaveDraft}>
							{busy ? "Saving…" : "Save draft"}
						</Button>
					)}
					{isDraftEditable && (
						<Button variant="primary" disabled={busy} onClick={handleSendDraft}>
							{busy
								? "Sending…"
								: willNeedApproval
									? "Send for approval"
									: "Send to supplier"}
						</Button>
					)}
					{po.status === "approval" && canApprove && (
						<>
							<Button disabled={busy} onClick={onReturnToDraft}>
								Return to draft
							</Button>
							<Button
								variant="primary"
								disabled={busy}
								onClick={() =>
									onApprove(
										po.expected ?? defaultExpected,
										Boolean(values.sendEmail) && hasSupplierEmail,
									)
								}
							>
								{busy ? "Approving…" : "Approve and send"}
							</Button>
						</>
					)}
					{receivable && (
						<Button
							type="submit"
							form={formId}
							variant="primary"
							disabled={nothingReceived || busy}
						>
							{busy ? "Recording…" : "Record delivery"}
						</Button>
					)}
				</>
			}
		>
			{supplier && (
				<div className="flex items-center gap-1 rounded-md bg-subtle p-3">
					<span className="flex min-w-0 flex-1 flex-col">
						<strong className="text-fg">{supplier.contact || supplier.business}</strong>
						<span className="text-small text-fg-secondary">
							{[supplier.phone, supplier.email].filter(Boolean).join(" · ")}
						</span>
					</span>
					{digits && (
						<>
							<IconLink
								href={`tel:+${digits}`}
								aria-label={`Call ${supplier.contact || supplier.business}`}
								title="Call"
							>
								<Phone aria-hidden="true" />
							</IconLink>
							<IconLink
								href={`https://wa.me/${digits}`}
								target="_blank"
								rel="noopener noreferrer"
								aria-label={`Message ${supplier.contact || supplier.business} on WhatsApp`}
								title="WhatsApp"
							>
								<MessageCircle aria-hidden="true" />
							</IconLink>
						</>
					)}
				</div>
			)}

			{po.status === "approval" && (
				<p
					role="status"
					className="rounded-md border border-warning-line bg-warning-subtle p-3 text-body text-fg"
				>
					<strong>Waiting for approval.</strong> Over {formatNaira(approvalLimit)}, so{" "}
					{APPROVERS} must approve before it&apos;s sent.
					{po.approvalRequested && ` Requested ${po.approvalRequested}.`}
				</p>
			)}

			{isDraftEditable ? (
				<form noValidate onSubmit={handleSendDraft} className="flex flex-col gap-4">
					<DataTable
						tableId={`po-draft-${po.number}`}
						compact
						columns={draftColumns}
						rows={po.lines.map((l) => ({ ...l, id: l.sku }))}
					/>

					<div className="flex items-center justify-between text-lg">
						<span className="text-fg-secondary">Total</span>
						<strong className="tabular">{money(displayTotal)}</strong>
					</div>

					{willNeedApproval && (
						<p
							role="status"
							className="rounded-md border border-warning-line bg-warning-subtle p-3 text-small text-fg"
						>
							Over {formatNaira(approvalLimit)}: sending routes this order to{" "}
							{APPROVERS} for approval first.
						</p>
					)}

					<div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
						{field({
							name: "expected",
							type: "date",
							label: "Expected delivery",
							minDate: today,
							validation: { required: "Pick a date" },
						})}
						{field({
							name: "deliverTo",
							type: "select",
							label: "Deliver to",
							options: deliverChoices.map((d) => ({ label: d, value: d })),
						})}
						{field({
							name: "paymentTerms",
							type: "select",
							label: "Payment terms",
							options: termsChoices.map((t) => ({ label: t, value: t })),
						})}
					</div>

					{field({
						name: "note",
						type: "textarea",
						label: "Note to supplier (optional)",
						placeholder: "Delivery instructions or quality specs",
						rows: 2,
					})}

					{!willNeedApproval && hasSupplierEmail && (
						<div className="border-t border-line pt-3">
							{field({
								name: "sendEmail",
								type: "checkbox",
								label: (
									<span className="flex flex-col">
										Email purchase order to {supplier!.email}
										<span className="text-small text-fg-secondary">
											Accounting is automatically CC&apos;d.
										</span>
									</span>
								),
							})}
						</div>
					)}
				</form>
			) : (
				<>
					<DataTable
						tableId={`po-${po.number}`}
						compact
						columns={lineColumns}
						rows={po.lines.map((l) => ({ ...l, id: l.sku }))}
					/>

					<div className="flex items-center justify-between text-lg">
						<span className="text-fg-secondary">Total</span>
						<strong className="tabular">{money(displayTotal)}</strong>
					</div>

					<dl className="grid gap-2 rounded-md border border-line bg-surface p-3 text-small sm:grid-cols-2">
						{po.expected && (
							<div>
								<dt className="text-fg-tertiary">Expected delivery</dt>
								<dd className="font-medium text-fg">{poDate(po.expected)}</dd>
							</div>
						)}
						{po.deliverTo && (
							<div>
								<dt className="text-fg-tertiary">Deliver to</dt>
								<dd className="font-medium text-fg">{po.deliverTo}</dd>
							</div>
						)}
						{po.paymentTerms && (
							<div>
								<dt className="text-fg-tertiary">Payment terms</dt>
								<dd className="font-medium text-fg">{po.paymentTerms}</dd>
							</div>
						)}
						{po.deliveredOn && po.status !== "draft" && (
							<div>
								<dt className="text-fg-tertiary">Last delivery</dt>
								<dd className="font-medium text-fg">
									{poDate(po.deliveredOn)}
									{po.quality ? ` · ${po.quality.toLowerCase()}` : ""}
								</dd>
							</div>
						)}
						{po.note && (
							<div className="sm:col-span-2">
								<dt className="text-fg-tertiary">Note to supplier</dt>
								<dd className="text-fg">{po.note}</dd>
							</div>
						)}
					</dl>

					{po.status === "approval" && canApprove && hasSupplierEmail && (
						<div className="border-t border-line pt-3">
							{field({
								name: "sendEmail",
								type: "checkbox",
								label: (
									<span className="flex flex-col">
										Email purchase order to {supplier!.email} on approval
										<span className="text-small text-fg-secondary">
											Accounting is automatically CC&apos;d.
										</span>
									</span>
								),
							})}
						</div>
					)}
				</>
			)}

			{receivable && (
				<form
					id={formId}
					noValidate
					aria-labelledby={`${formId}-title`}
					onSubmit={handleSubmit(async (v) => {
						if (busy) return;
						const received = Object.fromEntries(
							po.lines.map((l) => [l.sku, parseQty(v[nowKey(l.sku)]) || 0]),
						);
						await onRecordDelivery(
							received,
							dayjs(String(v.date)).format("YYYY-MM-DD"),
							v.quality as DeliveryQuality,
						);
					})}
					className="flex flex-col gap-4 border-t border-line pt-4"
				>
					<h3 id={`${formId}-title`} className="text-h3">
						Record a delivery
					</h3>
					<div className="grid gap-4 sm:grid-cols-2">
						{po.lines.map((l) => {
							const left = Math.max(0, Number((l.ordered - l.received).toFixed(2)));
							return field({
								name: nowKey(l.sku),
								type: "text",
								label: `${l.name} received now (${l.unit}s)`,
								inputMode: "decimal",
								disabled: left <= 0,
								description:
									left > 0
										? `${unitQty(left, l.unit)} still to come`
										: "All received",
								validation: {
									validate: (v: string) => {
										if (left <= 0) return true;
										const n = parseQty(v);
										if (Number.isNaN(n) || n < 0) return "Enter 0 or more";
										if (n > left) {
											return `More than the ${unitQty(left, l.unit)} still to come`;
										}
										return true;
									},
								},
							});
						})}
						{field({
							name: "date",
							type: "date",
							label: "Delivery date",
							maxDate: today,
							validation: { required: "Pick the delivery date" },
						})}
					</div>
					{field({
						name: "quality",
						type: "radio",
						label: "Quality on arrival",
						description:
							"Feeds the supplier's reliability rating with on-time delivery.",
						options: QUALITY.map((q) => ({ label: q, value: q })),
					})}
				</form>
			)}
		</Drawer>
	);
}
