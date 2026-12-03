"use client";

import { useTransition } from "react";
import Link from "next/link";
import dayjs from "dayjs";
import { Printer, Send } from "lucide-react";
import { toast } from "sonner";
import { Avatar, Card } from "@/components/common/card";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import PageTitle from "@/components/layout/pageTitle";
import PageWrapper from "@/components/layout/pageWrapper";
import { formatNaira } from "@/lib/currency";
import {
	recordInvoicePaymentAction,
	sendInvoiceEmailAction,
} from "@/app/(dashboard)/invoices/actions";
import {
	INVOICE_STATUS,
	PAYMENT_METHOD_LABELS,
	balanceOf,
	issuedLabel,
	statusOf,
	type InvoiceDetail,
} from "@/lib/invoices";
import type { BankDetails, CompanyDetails } from "@/lib/companySettings";
import InvoiceDocument from "./invoiceDocument";
import RecordPaymentForm, { type PaymentInput } from "./recordPaymentForm";

const initialsOf = (name: string) =>
	name
		.split(/\s+/)
		.filter(Boolean)
		.map((w) => w[0])
		.join("")
		.slice(0, 2)
		.toUpperCase();

export default function InvoiceDetailView({
	detail,
	others,
	canRecordPayment,
	canSendInvoice,
	canOpenWorkOrders,
	today,
	company,
	bank,
	footer,
}: {
	detail: InvoiceDetail;
	/** The other invoices, for the "Other invoices" list. */
	others: { id: string; client: string; status: "part" | "paid" }[];
	canRecordPayment: boolean;
	canSendInvoice: boolean;
	canOpenWorkOrders: boolean;
	/** YYYY-MM-DD, the latest date a payment can be recorded for. */
	today: string;
	company: CompanyDetails;
	bank: BankDetails;
	footer: string;
}) {
	const [sending, startSending] = useTransition();
	const { invoice, billTo, jobCard } = detail;
	const { payments } = invoice;
	const balance = balanceOf(invoice);
	const status = INVOICE_STATUS[statusOf(invoice)];

	const sendInvoice = () => {
		startSending(async () => {
			const res = await sendInvoiceEmailAction(invoice.id);
			if (!res.ok) {
				toast.error(res.message);
				return;
			}
			toast.success(
				res.data.ccCount > 0
					? `Invoice emailed to ${res.data.to} (Accounting copied).`
					: `Invoice emailed to ${res.data.to}.`,
			);
		});
	};

	const recordPayment = async (values: PaymentInput) => {
		const result = await recordInvoicePaymentAction(invoice.id, values);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		toast.success(
			result.data.balance === 0
				? `Balance recorded (ref ${values.reference}). Paid in full.`
				: `${formatNaira(values.amount)} recorded (ref ${values.reference}).`,
		);
	};

	return (
		<PageWrapper>
			<div className="print:hidden">
				<PageTitle
					breadcrumbs={[{ label: "Invoices", href: "/invoices" }, { label: invoice.id }]}
					pageTitle={invoice.client}
					badge={{ label: status.label, variant: status.tone }}
					pageDescription={[
						invoice.id,
						`Created by ${invoice.createdBy} (${invoice.createdByRole}), ${issuedLabel(invoice)}`,
						`From quote ${invoice.quoteNumber} v${invoice.quoteVersion}`,
					]
						.filter(Boolean)
						.join(" · ")}
					actions={
						<>
							<Button onClick={() => window.print()}>
								<Printer />
								Print / Save PDF
							</Button>
							<Button
								variant="primary"
								disabled={!canSendInvoice || !billTo.email || sending}
								title={
									!billTo.email
										? "This client has no email address"
										: !canSendInvoice
											? "You don't have permission to email invoices"
											: `Email ${invoice.id} to ${billTo.email}`
								}
								onClick={sendInvoice}
							>
								<Send />
								{sending ? "Sending…" : "Email to client"}
							</Button>
						</>
					}
				/>
			</div>

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start print:block">
				<div className="min-w-0">
					<InvoiceDocument
						detail={detail}
						balance={balance}
						company={company}
						bank={bank}
						footer={footer}
					/>
				</div>

				<aside
					aria-label="Invoice summary"
					className="flex min-w-0 flex-col gap-6 print:hidden"
				>
					<Card aria-labelledby="details-title">
						<h2 id="details-title">Details</h2>
						<dl className="flex flex-col gap-3 text-body">
							<Detail label="Created by">
								<span className="flex items-center gap-2">
									<Avatar
										initials={initialsOf(invoice.createdBy)}
										className="size-6 text-xs"
									/>
									{invoice.createdBy}, {invoice.createdByRole}
								</span>
							</Detail>
							<Detail label="Created">{issuedLabel(invoice)}</Detail>
							<Detail label="How">Deposit recorded on quote</Detail>
							<Detail label="Quote">
								<Link href={`/quotes/${invoice.quoteNumber}`}>
									{invoice.quoteNumber} v{invoice.quoteVersion}
								</Link>
							</Detail>
							{jobCard && (
								<Detail label="Job card">
									{canOpenWorkOrders ? (
										<Link href={`/work-orders/${jobCard.number}`}>
											{jobCard.number}
										</Link>
									) : (
										jobCard.number
									)}
								</Detail>
							)}
							{detail.quotePreparedBy && (
								<Detail label="Quote prepared by">{detail.quotePreparedBy}</Detail>
							)}
						</dl>
					</Card>

					<Card aria-labelledby="payments-title">
						<h2 id="payments-title">Payments</h2>
						<ul className="flex flex-col">
							{payments.map((p) => (
								<li
									key={p.id}
									className="flex items-start justify-between gap-3 border-t border-line py-3 first:border-t-0 first:pt-0"
								>
									<span className="flex flex-col">
										<strong className="text-fg">{p.label}</strong>
										<span className="text-small text-fg-tertiary">
											{[
												dayjs(p.date).format("D MMM YYYY"),
												PAYMENT_METHOD_LABELS[p.method],
												p.reference ? `ref ${p.reference}` : null,
												`recorded by ${p.recordedBy}`,
											]
												.filter(Boolean)
												.join(" · ")}
										</span>
									</span>
									<strong className="whitespace-nowrap text-fg tabular">
										{formatNaira(p.amount)}
									</strong>
								</li>
							))}
						</ul>

						{balance > 0 &&
							(canRecordPayment ? (
								<>
									<hr className="border-line" />
									<RecordPaymentForm
										// a fresh form, with the new balance, after each payment
										key={balance}
										balance={balance}
										today={today}
										earliest={
											payments[0]?.date ?? invoice.issuedAt.slice(0, 10)
										}
										onRecord={recordPayment}
									/>
								</>
							) : (
								<p className="text-small text-fg-tertiary">
									{formatNaira(balance)} is still due. Accounting records payments
									once the transfer lands.
								</p>
							))}

						{balance === 0 && (
							<div
								role="status"
								className="rounded-md border border-success-line bg-success-subtle px-4 py-3 text-body text-fg"
							>
								<strong>Paid in full.</strong> Production can release the order for
								delivery
								{jobCard && canOpenWorkOrders && (
									<>
										{" "}
										on{" "}
										<Link href={`/work-orders/${jobCard.number}`}>
											{jobCard.number}
										</Link>
									</>
								)}
								.
							</div>
						)}
					</Card>

					{others.length > 0 && (
						<Card flush aria-labelledby="others-title">
							<div className="border-b border-line px-5 py-4">
								<h2 id="others-title">Other invoices</h2>
							</div>
							<ul className="px-5">
								{others.map((o) => (
									<li
										key={o.id}
										className="flex items-center gap-3 border-t border-line py-3 first:border-t-0"
									>
										<span className="flex min-w-0 flex-1 flex-col">
											<Link
												href={`/invoices/${o.id}`}
												className="font-bold text-fg no-underline hover:underline"
											>
												{o.client}
											</Link>
											<span className="text-small text-fg-tertiary">
												{o.id}
											</span>
										</span>
										<Badge variant={INVOICE_STATUS[o.status].tone}>
											{INVOICE_STATUS[o.status].label}
										</Badge>
									</li>
								))}
							</ul>
						</Card>
					)}
				</aside>
			</div>
		</PageWrapper>
	);
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
			<dt className="text-fg-secondary">{label}</dt>
			<dd className="text-end text-fg">{children}</dd>
		</div>
	);
}
