"use client";

import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import MainForm from "@/components/forms";
import type { FormFieldConfig } from "@/components/forms/types";
import type { MarkupCategory, PricingChange } from "@/lib/pricing";
import { wholeNaira } from "@/lib/quoteBuilder";
import { saveMarkupCategoryAction } from "@/app/(dashboard)/pricing/actions";

type Values = {
	name: string;
	markup: string;
	ceiling: string;
	exampleCost: string;
};

const parseDecimal = (v: string) => {
	const cleaned = String(v ?? "")
		.replace(/,/g, "")
		.trim();
	if (!cleaned) return NaN;
	const n = Number(cleaned);
	return Number.isFinite(n) ? n : NaN;
};

const parseOptionalMoney = (v: string) => {
	const cleaned = String(v ?? "")
		.replace(/,/g, "")
		.trim();
	if (!cleaned) return 0;
	const n = Number(cleaned);
	return Number.isFinite(n) ? n : NaN;
};

/** Add a markup category or edit its name, default markup, ceiling, and example cost. */
export default function CategoryDrawer({
	category,
	onSaved,
	onRemove,
	onClose,
}: {
	/** The category being edited; leave out to add a new one. */
	category?: MarkupCategory;
	onSaved: (category: MarkupCategory, historyEntry: PricingChange | null) => void;
	onRemove?: () => void;
	onClose: () => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	const [serverError, setServerError] = useState<string | null>(null);

	const methods = useForm<Values>({
		mode: "onTouched",
		defaultValues: {
			name: category?.name ?? "",
			markup: category ? String(category.markup) : "",
			ceiling: category ? String(category.ceiling) : "",
			exampleCost: category?.exampleCost ? category.exampleCost.toLocaleString("en-NG") : "",
		},
	});

	const [watchedMarkup, watchedExampleCost] = useWatch({
		control: methods.control,
		name: ["markup", "exampleCost"],
	});

	const exampleDescription = useMemo(() => {
		const cost = parseOptionalMoney(watchedExampleCost ?? "");
		const pct = parseDecimal(watchedMarkup ?? "");
		if (Number.isFinite(cost) && cost > 0 && Number.isFinite(pct) && pct >= 0) {
			return `Preview: Cost ${wholeNaira(cost)} → price ${wholeNaira(cost * (1 + pct / 100))}`;
		}
		return "Optional sample production cost used to illustrate the selling price in the table.";
	}, [watchedExampleCost, watchedMarkup]);

	const fields = useMemo<FormFieldConfig[]>(
		() => [
			{
				name: "name",
				type: "text",
				label: "Category name",
				placeholder: "e.g. Seating, Tables, Beds",
				defaultValue: category?.name ?? "",
				validation: {
					required: "Category name is required",
					maxLength: { value: 80, message: "Name must be 80 characters or fewer" },
				},
			},
			{
				name: "markup",
				type: "text",
				label: "Default markup (%)",
				placeholder: "e.g. 40",
				defaultValue: category ? String(category.markup) : "",
				inputProps: { inputMode: "decimal" },
				validation: {
					required: "Markup is required",
					deps: ["ceiling"],
					validate: (v: string) => {
						const n = parseDecimal(v);
						if (Number.isNaN(n) || n < 0) return "Enter 0% or higher";
						if (n > 999.99) return "Cannot exceed 999.99%";
						const ceiling = parseDecimal(methods.getValues("ceiling"));
						if (!Number.isNaN(ceiling) && n > ceiling) {
							return `Cannot be above the ${ceiling}% ceiling`;
						}
						return true;
					},
				},
			},
			{
				name: "ceiling",
				type: "text",
				label: "Markup ceiling (%)",
				placeholder: "e.g. 55",
				defaultValue: category ? String(category.ceiling) : "",
				inputProps: { inputMode: "decimal" },
				validation: {
					required: "Ceiling is required",
					deps: ["markup"],
					validate: (v: string) => {
						const n = parseDecimal(v);
						if (Number.isNaN(n) || n < 0) return "Enter 0% or higher";
						if (n > 999.99) return "Cannot exceed 999.99%";
						const markup = parseDecimal(methods.getValues("markup"));
						if (!Number.isNaN(markup) && n < markup) {
							return `Must be at least the ${markup}% markup`;
						}
						return true;
					},
				},
			},
			{
				name: "exampleCost",
				type: "text",
				label: "Example cost (₦, optional)",
				placeholder: "e.g. 300,000",
				description: exampleDescription,
				defaultValue: category?.exampleCost
					? category.exampleCost.toLocaleString("en-NG")
					: "",
				inputProps: { inputMode: "decimal" },
				validation: {
					validate: (v: string) => {
						const n = parseOptionalMoney(v);
						if (Number.isNaN(n) || n < 0) return "Enter ₦0 or higher";
						if (n > 1_000_000_000_000) return "Example cost looks too high";
						return true;
					},
				},
			},
		],
		[category, exampleDescription, methods],
	);

	const handleSubmit = async (v: Values) => {
		if (submitting) return;
		setServerError(null);
		setSubmitting(true);

		const result = await saveMarkupCategoryAction({
			id: category?.id,
			name: v.name.trim(),
			markup: parseDecimal(v.markup),
			ceiling: parseDecimal(v.ceiling),
			exampleCost: parseOptionalMoney(v.exampleCost) || 0,
		});

		setSubmitting(false);

		if (!result.ok) {
			setServerError(result.message);
			return;
		}

		onSaved(result.data.category, result.data.historyEntry);
	};

	const inUse = (category?.types ?? 0) > 0;

	return (
		<Drawer
			title={category ? `Edit ${category.name}` : "Add markup category"}
			description="Default markups and ceilings apply to new quotes; sent quotes keep their prices."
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
				rowPairs={[["markup", "ceiling"]]}
				hideRequiredMarks
				isLoading={submitting}
				onSubmit={handleSubmit}
				renderFooter={({ canSubmit }) => (
					<div className="flex flex-wrap items-center gap-3">
						{onRemove && (
							<Button
								variant="danger"
								onClick={onRemove}
								disabled={submitting || inUse}
								title={
									inUse
										? `Move or delete the ${category!.types} furniture ${category!.types === 1 ? "type" : "types"} in this category first`
										: undefined
								}
							>
								Remove category
							</Button>
						)}
						<span className="flex-1" />
						<Button onClick={onClose} disabled={submitting}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" disabled={!canSubmit || submitting}>
							{submitting
								? category
									? "Saving…"
									: "Adding…"
								: category
									? "Save changes"
									: "Add category"}
						</Button>
					</div>
				)}
			/>
		</Drawer>
	);
}
