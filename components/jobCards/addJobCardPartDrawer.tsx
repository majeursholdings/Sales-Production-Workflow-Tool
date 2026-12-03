"use client";

import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import type { AddJobCardPart } from "@/app/(dashboard)/work-orders/actions";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import type { FormFieldConfig } from "@/components/forms/types";
import { qtyLabel } from "@/lib/inventory";
import { parseHours, type JobCard, type PartOption } from "@/lib/jobCards";

type Values = {
	sku: string;
	qty: string;
};

/** Add an extra part to an open job card's picking list and reserve whatever is free in stock. */
export default function AddJobCardPartDrawer({
	card,
	parts,
	onSave,
	onClose,
}: {
	card: JobCard;
	parts: PartOption[];
	onSave: (part: AddJobCardPart) => void | Promise<void>;
	onClose: () => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	const methods = useForm<Values>({ mode: "onTouched" });
	const selectedSku = useWatch({ control: methods.control, name: "sku" });
	const selectedPart = parts.find((p) => p.sku === selectedSku);

	const fields: FormFieldConfig[] = [
		{
			name: "sku",
			type: "combobox",
			label: "Part",
			placeholder: "Pick a part from inventory",
			emptyMessage: "No matching parts available",
			defaultValue: "",
			options: parts.map((p) => ({
				value: p.sku,
				label: `${p.name} (${p.sku}) · ${qtyLabel(Math.max(0, p.available), p.unit)} free`,
			})),
			validation: validators.required("Part"),
		},
		{
			name: "qty",
			type: "text",
			label: selectedPart ? `Quantity (${selectedPart.unit})` : "Quantity",
			inputMode: "decimal",
			defaultValue: "",
			description:
				"What's free in stock is reserved immediately; anything short shows for procurement.",
			validation: {
				validate: (v: string) => parseHours(v) > 0 || "Enter how many are needed",
			},
		},
	];

	return (
		<Drawer
			title="Add part to picking list"
			description={`${card.id} · ${card.client}`}
			onClose={() => {
				if (!submitting) onClose();
			}}
		>
			<MainForm<Values>
				methods={methods}
				fields={fields}
				isLoading={submitting}
				hideRequiredMarks
				requireValidToSubmit={false}
				onSubmit={async (v) => {
					setSubmitting(true);
					try {
						await onSave({
							sku: v.sku,
							qty: parseHours(v.qty),
						});
					} finally {
						setSubmitting(false);
					}
				}}
				renderFooter={({ isLoading }) => (
					<div className="flex flex-wrap items-center justify-end gap-3">
						<Button onClick={onClose} disabled={isLoading}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" disabled={isLoading}>
							{isLoading ? "Adding…" : "Add part"}
						</Button>
					</div>
				)}
			/>
		</Drawer>
	);
}
