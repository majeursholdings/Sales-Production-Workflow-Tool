"use client";

import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import type { FormFieldConfig } from "@/components/forms/types";
import { CHARGED_PER_OPTIONS, type CostItem } from "@/lib/costRates";
import { saveCostItemAction } from "@/app/(dashboard)/cost-rates/actions";

type Values = { name: string; type: CostItem["type"]; per: string; amount: string; note: string };

const parseAmount = (v: string) => {
	const cleaned = String(v ?? "")
		.replace(/,/g, "")
		.trim();
	if (!cleaned) return 0;
	const n = Number(cleaned);
	return Number.isFinite(n) ? n : NaN;
};

/** Add a standard cost item, or edit one. */
export default function CostItemDrawer({
	item,
	onSaved,
	onRemove,
	onClose,
}: {
	/** The item being edited; leave out to add a new one. */
	item?: CostItem;
	onSaved: (item: CostItem) => void;
	onRemove?: () => void;
	onClose: () => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	const [serverError, setServerError] = useState<string | null>(null);

	const methods = useForm<Values>({
		mode: "onTouched",
		defaultValues: {
			name: item?.name ?? "",
			type: item?.type ?? "Direct",
			per: item?.per ?? CHARGED_PER_OPTIONS[0],
			amount: item?.amount ? item.amount.toLocaleString("en-NG") : "",
			note: item?.note ?? "",
		},
	});

	const fields = useMemo<FormFieldConfig[]>(() => {
		const chargedOptions =
			item && !CHARGED_PER_OPTIONS.includes(item.per as (typeof CHARGED_PER_OPTIONS)[number])
				? [item.per, ...CHARGED_PER_OPTIONS]
				: [...CHARGED_PER_OPTIONS];
		return [
			{
				name: "name",
				type: "text",
				label: "Cost item",
				placeholder: "e.g. Glass top from a third party",
				defaultValue: item?.name ?? "",
				validation: {
					required: "Cost item name is required",
					maxLength: { value: 120, message: "Name must be under 120 characters" },
				},
			},
			{
				name: "type",
				type: "select",
				label: "Type",
				defaultValue: item?.type ?? "Direct",
				options: [
					{ label: "Direct", value: "Direct" },
					{ label: "Indirect", value: "Indirect" },
				],
			},
			{
				name: "per",
				type: "select",
				label: "Charged",
				defaultValue: item?.per ?? CHARGED_PER_OPTIONS[0],
				options: chargedOptions.map((v) => ({ label: v, value: v })),
			},
			{
				name: "amount",
				type: "text",
				label: "Amount (₦)",
				placeholder: "Leave blank to enter on each quote",
				description: "Leave blank for third-party work that's quoted per project.",
				defaultValue: item?.amount ? item.amount.toLocaleString("en-NG") : "",
				inputProps: { inputMode: "decimal" },
				validation: {
					validate: (v: string) => {
						const n = parseAmount(v);
						if (Number.isNaN(n) || n < 0) return "Enter an amount of ₦0 or more";
						if (n > 1_000_000_000_000) return "Amount looks too high";
						return true;
					},
				},
			},
			{
				name: "note",
				type: "textarea",
				label: "Notes (optional)",
				placeholder: "What it covers, who supplies it",
				description: "Shown under the item's name.",
				defaultValue: item?.note ?? "",
				rows: 3,
				validation: validators.maxLength(500, "Notes"),
			},
		];
	}, [item]);

	const handleSubmit = async (v: Values) => {
		if (submitting) return;
		setServerError(null);
		setSubmitting(true);

		const result = await saveCostItemAction({
			id: item?.id,
			name: v.name.trim(),
			note: v.note?.trim() ?? "",
			type: v.type,
			per: v.per,
			amount: parseAmount(v.amount) || 0,
		});

		setSubmitting(false);

		if (!result.ok) {
			setServerError(result.message);
			return;
		}

		onSaved(result.data);
	};

	return (
		<Drawer
			title={item ? `Edit ${item.name}` : "Add cost item"}
			description="Standard items can be added to a furniture type or a quote in one click."
			onClose={onClose}
		>
			{serverError && (
				<div
					role="alert"
					className="mb-4 rounded-md border border-danger-line bg-danger-subtle px-3.5 py-2.5 text-small text-danger-fg"
				>
					{serverError}
				</div>
			)}

			<MainForm<Values>
				methods={methods}
				fields={fields}
				rowPairs={[["type", "per"]]}
				hideRequiredMarks
				isLoading={submitting}
				onSubmit={handleSubmit}
				renderFooter={({ canSubmit }) => (
					<div className="flex flex-wrap items-center gap-3">
						{onRemove && (
							<Button variant="danger" onClick={onRemove} disabled={submitting}>
								Remove cost item
							</Button>
						)}
						<span className="flex-1" />
						<Button onClick={onClose} disabled={submitting}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" disabled={!canSubmit || submitting}>
							{submitting
								? item
									? "Saving…"
									: "Adding…"
								: item
									? "Save changes"
									: "Add cost item"}
						</Button>
					</div>
				)}
			/>
		</Drawer>
	);
}
