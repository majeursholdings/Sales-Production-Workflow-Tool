"use client";

import { useState } from "react";
import dayjs from "dayjs";
import { useForm } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import type { FormFieldConfig } from "@/components/forms/types";
import { formatNaira } from "@/lib/currency";
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from "@/lib/invoices";

type PaymentValues = {
	amount: string;
	date: string;
	method: PaymentMethod;
	reference: string;
};
export type PaymentInput = {
	amount: number;
	date: string;
	method: PaymentMethod;
	reference: string;
};

const parseAmount = (value: string) => {
	const cleaned = String(value ?? "").replace(/[₦,\s]/g, "").trim();
	if (!cleaned) return NaN;
	return Math.round(Number(cleaned) * 100) / 100;
};

const formatEditableBalance = (balance: number) =>
	balance.toFixed(2).replace(/\.00$/, "");

/** The form for recording a payment against what's still owing, shown inside the Payments card. The amount starts as the full balance. */
export default function RecordPaymentForm({
	balance,
	today,
	earliest,
	onRecord,
}: {
	balance: number;
	/** YYYY-MM-DD */
	today: string;
	/** YYYY-MM-DD: payments can't land before the invoice's first payment. */
	earliest: string;
	onRecord: (values: PaymentInput) => Promise<void>;
}) {
	const [submitting, setSubmitting] = useState(false);
	const initialAmount = formatEditableBalance(balance);
	const methods = useForm<PaymentValues>({
		mode: "onTouched",
		defaultValues: {
			amount: initialAmount,
			date: today,
			method: "transfer",
			reference: "",
		},
	});

	const fields: FormFieldConfig[] = [
		{
			name: "amount",
			type: "text",
			label: "Amount received (₦)",
			inputMode: "decimal",
			defaultValue: initialAmount,
			description: `Balance due is ${formatNaira(balance)}.`,
			validation: {
				validate: (value: string) => {
					const amount = parseAmount(value);
					if (!Number.isFinite(amount) || !(amount > 0)) {
						return "Enter an amount greater than ₦0.";
					}
					if (amount > balance) {
						return `That's more than the ${formatNaira(balance)} due.`;
					}
					return true;
				},
			},
		},
		{
			name: "date",
			type: "date",
			label: "Date received",
			defaultValue: today,
			minDate: earliest,
			maxDate: today,
			validation: validators.required("Date received"),
		},
		{
			name: "method",
			type: "select",
			label: "Payment method",
			defaultValue: "transfer",
			options: (Object.entries(PAYMENT_METHOD_LABELS) as [PaymentMethod, string][]).map(
				([value, label]) => ({ value, label }),
			),
		},
		{
			name: "reference",
			type: "text",
			label: "Transfer reference",
			placeholder: "From the bank alert or receipt",
			validation: {
				validate: (v: string) => v.trim().length > 0 || "Enter the transfer reference.",
			},
		},
	];

	return (
		<section className="flex flex-col gap-4" aria-labelledby="record-payment-title">
			<h3 id="record-payment-title" className="text-h3 font-bold">
				Record balance payment
			</h3>
			<MainForm<PaymentValues>
				methods={methods}
				fields={fields}
				isLoading={submitting}
				hideRequiredMarks
				requireValidToSubmit={false}
				onSubmit={async (values) => {
					setSubmitting(true);
					try {
						await onRecord({
							amount: parseAmount(values.amount),
							// the date input hands back an ISO timestamp once changed
							date: dayjs(values.date).format("YYYY-MM-DD"),
							method: values.method,
							reference: values.reference.trim(),
						});
					} finally {
						setSubmitting(false);
					}
				}}
				renderFooter={({ isLoading }) => (
					<Button
						type="submit"
						variant="primary"
						className="w-full"
						disabled={isLoading}
					>
						{isLoading ? "Recording…" : "Record payment"}
					</Button>
				)}
			/>
		</section>
	);
}
