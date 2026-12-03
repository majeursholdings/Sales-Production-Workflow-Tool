"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { Callout } from "@/components/common/card";
import { Drawer } from "@/components/common/drawer";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import type { FormFieldConfig } from "@/components/forms/types";
import {
	CATEGORY_LABELS,
	PAYMENT_METHODS,
	RECORDABLE_CATEGORIES,
	type FinanceCategory,
} from "@/lib/finance";

export type ExpenseValues = {
	date: string;
	category: FinanceCategory;
	amount: string;
	paidTo: string;
	method: (typeof PAYMENT_METHODS)[number]["value"];
	reference: string;
	note: string;
};

export const parseExpenseAmount = (value: string) =>
	Number(
		String(value ?? "")
			.replace(/,/g, "")
			.trim(),
	);

/** Right-hand drawer for recording or editing a running cost (wages, rent, power, delivery…). */
export default function RecordExpenseDrawer({
	today,
	initial,
	onSave,
	onClose,
}: {
	today: string;
	/** When set, edits an existing manual expense instead of creating a new one. */
	initial?: ExpenseValues;
	onSave: (values: ExpenseValues) => Promise<void>;
	onClose: () => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	const isEdit = Boolean(initial);
	const defaults: ExpenseValues = initial ?? {
		date: today,
		category: "del",
		amount: "",
		paidTo: "",
		method: "transfer",
		reference: "",
		note: "",
	};
	const methods = useForm<ExpenseValues>({
		mode: "onTouched",
		defaultValues: defaults,
	});

	const fields: FormFieldConfig[] = [
		{
			name: "date",
			type: "date",
			label: "Date paid",
			defaultValue: defaults.date,
			maxDate: today,
			validation: validators.required("Date paid"),
		},
		{
			name: "category",
			type: "select",
			label: "Category",
			defaultValue: defaults.category,
			options: RECORDABLE_CATEGORIES.map((value) => ({
				value,
				label: CATEGORY_LABELS[value],
			})),
		},
		{
			name: "amount",
			type: "amount",
			label: "Amount (₦), VAT included",
			placeholder: "0",
			defaultValue: defaults.amount,
			validation: {
				validate: (value: string) => {
					const n = parseExpenseAmount(value);
					return (Number.isFinite(n) && n > 0) || "Enter an amount greater than ₦0.";
				},
			},
		},
		{
			name: "paidTo",
			type: "text",
			label: "Paid to",
			placeholder: "Person or business",
			defaultValue: defaults.paidTo,
			validation: { validate: (v: string) => v.trim().length > 0 || "Enter who was paid." },
		},
		{
			name: "method",
			type: "select",
			label: "Payment method",
			defaultValue: defaults.method,
			options: PAYMENT_METHODS.map(({ value, label }) => ({ value, label })),
		},
		{
			name: "reference",
			type: "text",
			label: "Reference (optional)",
			placeholder: "Bank or receipt number",
			defaultValue: defaults.reference,
		},
		{
			name: "note",
			type: "textarea",
			label: "Note (optional)",
			placeholder: "What it was for",
			defaultValue: defaults.note,
			rows: 3,
		},
	];

	return (
		<Drawer
			title={isEdit ? "Edit expense" : "Record expense"}
			description="For wages, rent, power, delivery and other running costs."
			onClose={() => {
				if (!submitting) onClose();
			}}
		>
			{!isEdit && (
				<Callout className="border border-info-line bg-info-subtle text-info-fg">
					Supplier materials come from Purchase orders and paid repairs come from Machines
					automatically. Don&apos;t record them here again.
				</Callout>
			)}
			<MainForm<ExpenseValues>
				methods={methods}
				fields={fields}
				isLoading={submitting}
				rowPairs={[
					["date", "category"],
					["method", "reference"],
				]}
				hideRequiredMarks
				requireValidToSubmit={false}
				onSubmit={async (values) => {
					setSubmitting(true);
					try {
						await onSave(values);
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
							{isLoading ? "Saving…" : isEdit ? "Save changes" : "Save expense"}
						</Button>
					</div>
				)}
			/>
		</Drawer>
	);
}
