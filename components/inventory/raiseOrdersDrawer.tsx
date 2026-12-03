"use client";

import { useId } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Button, LinkButton } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import { FormField } from "@/components/forms";
import type { FormFieldConfig } from "@/components/forms/types";
import { DataTable, type ColumnDef } from "@/components/tables";
import { costLabel, type OrderGroup, type OrderLine } from "@/lib/inventory";
import { plural } from "@/lib/suppliers";
import PartThumb from "./partThumb";

type Values = Record<string, string | boolean>;

const money = (n: number) =>
	`₦${n.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const onKey = (supplierId: string) => `on:${supplierId}`;
const qtyKey = (sku: string) => `qty:${sku}`;
const positiveQty = (v: unknown) => {
	const cleaned = String(v ?? "")
		.replace(/,/g, "")
		.trim();
	if (!cleaned) return 0;
	const n = Number(cleaned);
	return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Suggested draft orders, one per supplier: untick a supplier or change quantities, then create the drafts. */
export default function RaiseOrdersDrawer({
	groups,
	approvalLimit,
	busy,
	onCreate,
	onClose,
}: {
	groups: OrderGroup[];
	/** Orders over this go to the MD or GM first. */
	approvalLimit: number;
	busy: boolean;
	/** The ticked groups with the quantities as set. */
	onCreate: (groups: OrderGroup[]) => void;
	onClose: () => void;
}) {
	const formId = useId();
	const orderableGroups = groups.filter((g) => Boolean(g.supplierId));
	const unassignedCount = groups
		.filter((g) => !g.supplierId)
		.reduce((sum, g) => sum + g.lines.length, 0);

	const form = useForm<Values>({
		mode: "onTouched",
		defaultValues: Object.fromEntries([
			...orderableGroups.map((g) => [onKey(g.supplierId), true]),
			...orderableGroups.flatMap((g) => g.lines.map((l) => [qtyKey(l.sku), String(l.qty)])),
		]),
	});
	const { control, register, getValues, setValue, handleSubmit, formState } = form;
	const values = useWatch({ control }) as Values;

	const qtyOf = (sku: string) => positiveQty(values[qtyKey(sku)]);
	const totalOf = (g: OrderGroup) => g.lines.reduce((sum, l) => sum + qtyOf(l.sku) * l.price, 0);
	const picked = orderableGroups
		.filter((g) => values[onKey(g.supplierId)])
		.map((g) => ({
			...g,
			lines: g.lines.map((l) => ({ ...l, qty: qtyOf(l.sku) })).filter((l) => l.qty > 0),
		}))
		.filter((g) => g.lines.length > 0);
	const overLimit = picked.filter((g) => totalOf(g) > approvalLimit);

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

	const columns = (g: OrderGroup, on: boolean): ColumnDef<OrderLine & { id: string }>[] => [
		{
			key: "part",
			header: "Part",
			cell: (l) => (
				<span className="flex min-w-48 items-center gap-3">
					<PartThumb part={l} />
					<span className="flex min-w-0 flex-col">
						<strong className="text-fg">{l.name}</strong>
						<span className="text-small text-fg-secondary">{l.why}</span>
					</span>
				</span>
			),
		},
		{
			key: "qty",
			header: "Order",
			className: "w-40",
			cell: (l) => (
				<span className="flex items-start gap-2">
					<span className="w-20">
						{field({
							name: qtyKey(l.sku),
							type: "text",
							label: `${l.name} quantity`,
							hideLabel: true,
							inputMode: "decimal",
							disabled: !on || busy,
							className: "[&_input]:text-end",
							validation: {
								validate: (v: string, all: Values) =>
									!all[onKey(g.supplierId)] ||
									positiveQty(v) > 0 ||
									"Enter a quantity",
							},
						})}
					</span>
					<span className="pt-2.5 text-small text-fg-secondary">
						{qtyOf(l.sku) === 1 ? l.unit : `${l.unit}s`}
					</span>
				</span>
			),
		},
		{
			key: "line",
			header: "Line",
			className: "text-end",
			cell: (l) => (
				<span className="flex flex-col items-end">
					<strong className="whitespace-nowrap text-fg tabular">
						{money(qtyOf(l.sku) * l.price)}
					</strong>
					<span className="text-small whitespace-nowrap text-fg-tertiary">
						at {costLabel(l.price)}
					</span>
				</span>
			),
		},
	];

	return (
		<Drawer
			title="Raise purchase orders"
			description="Parts short for job cards or at their reorder level, grouped by supplier. One draft order per supplier."
			onClose={() => {
				if (!busy) onClose();
			}}
			footer={
				<>
					<LinkButton variant="ghost" size="sm" href="/purchase-orders/new">
						Start a blank order instead
					</LinkButton>
					<span className="flex-1" />
					<Button onClick={onClose} disabled={busy}>
						Cancel
					</Button>
					<Button
						type="submit"
						form={formId}
						variant="primary"
						disabled={picked.length === 0 || busy}
					>
						{busy
							? "Creating…"
							: picked.length === 0
								? "Create draft orders"
								: `Create ${plural(picked.length, "draft order")}`}
					</Button>
				</>
			}
		>
			<form
				id={formId}
				noValidate
				className="flex flex-col gap-4"
				onSubmit={handleSubmit(() => onCreate(picked))}
			>
				{orderableGroups.length === 0 && (
					<p className="text-body text-fg-secondary">
						{unassignedCount > 0
							? "Parts are short, but none have a supplier assigned yet. Edit each part to pick a main supplier first."
							: "Nothing to order: no part is short for a job card or at its reorder level."}
					</p>
				)}

				{unassignedCount > 0 && orderableGroups.length > 0 && (
					<p
						role="status"
						className="rounded-md border border-warning-line bg-warning-subtle p-3 text-small text-fg"
					>
						{plural(unassignedCount, "part")} ha{unassignedCount === 1 ? "s" : "ve"} no
						supplier assigned and {unassignedCount === 1 ? "is" : "are"} skipped here.
						Assign a main supplier to include {unassignedCount === 1 ? "it" : "them"}.
					</p>
				)}

				{orderableGroups.map((g) => {
					const on = !!values[onKey(g.supplierId)];
					return (
						<DataTable
							key={g.supplierId}
							tableId={`raise-${g.supplierId}`}
							compact
							columns={columns(g, on)}
							rows={g.lines.map((l) => ({ ...l, id: l.sku }))}
							rowClassName={() => (on ? undefined : "opacity-60")}
							toolbar={
								<div className="flex items-center gap-3 border-b border-line bg-subtle px-4 py-3">
									<div className="min-w-0 flex-1">
										{field({
											name: onKey(g.supplierId),
											type: "checkbox",
											disabled: busy,
											label: (
												<span className="flex flex-col">
													<strong className="text-fg">
														{g.supplier}
													</strong>
													<span className="text-small text-fg-secondary">
														{g.meta}
													</span>
												</span>
											),
										})}
									</div>
									<strong className="text-fg tabular">{money(totalOf(g))}</strong>
								</div>
							}
						/>
					);
				})}

				<p className="text-small text-fg-secondary">
					Quantities include the reorder level. Change them here or on each draft before
					sending. Orders over {costLabel(approvalLimit)} need MD or GM approval.
				</p>
				{overLimit.length > 0 && (
					<p
						role="status"
						className="rounded-md border border-warning-line bg-warning-subtle p-3 text-small text-fg"
					>
						{overLimit.map((g) => g.supplier).join(" and ")}{" "}
						{overLimit.length === 1 ? "is" : "are"} over {costLabel(approvalLimit)} and
						will go to MD or GM for approval.
					</p>
				)}
			</form>
		</Drawer>
	);
}
