"use client";

import { useState } from "react";
import Link from "next/link";
import dayjs from "dayjs";
import { Ban, Check, Clock, FileText, MoreHorizontal, Printer, Send, Wrench } from "lucide-react";
import { toast } from "sonner";
import {
	cancelQuoteAction,
	logQuoteFollowUpAction,
	recordQuoteDepositAction,
	resendQuoteEmailAction,
} from "@/app/(dashboard)/quotes/actions";
import { Badge } from "@/components/common/badge";
import { Button, LinkButton, buttonClasses } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import FollowUpMenu from "@/components/common/followUpMenu";
import { ConfirmDialog } from "@/components/common/modal";
import { SegmentedControl } from "@/components/common/segmented-control";
import { DateField } from "@/components/forms/datePicker";
import { Input, Select, Textarea } from "@/components/forms/input";
import PageTitle from "@/components/layout/pageTitle";
import PageWrapper from "@/components/layout/pageWrapper";
import { Table } from "@/components/tables";
import { Menu, MenuItem } from "@/components/tables/menu";
import { fillMessageTemplate } from "@/lib/companySettings";
import { formatNaira } from "@/lib/currency";
import { PAYMENT_METHOD_LABELS, type PaymentMethod } from "@/lib/invoices";
import { QUOTE_STATUS, subtotal, type QuoteDetail } from "@/lib/quotes";

const parseAmount = (value: string) => {
	const cleaned = String(value ?? "")
		.replace(/[₦,\s]/g, "")
		.trim();
	if (!cleaned) return NaN;
	return Math.round(Number(cleaned) * 100) / 100;
};

const formatEditableAmount = (n: number) =>
	(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, "");

export default function QuoteDetailView({
	detail,
	canRecordDeposit,
	canResend = false,
	canCancel = false,
	canOpenInvoices = true,
	canOpenWorkOrders = true,
	brandName = "Majeurs",
	whatsappTemplate = "",
	emailSignature = "",
}: {
	detail: QuoteDetail;
	canRecordDeposit: boolean;
	canResend?: boolean;
	canCancel?: boolean;
	canOpenInvoices?: boolean;
	canOpenWorkOrders?: boolean;
	brandName?: string;
	whatsappTemplate?: string;
	emailSignature?: string;
}) {
	const { quote, contact, versions, depositRate } = detail;
	const current = versions[0];
	const currentTotal = Math.round(subtotal(current.lines) * (1 + detail.vatRate) * 100) / 100;
	const deposit = Math.round(currentTotal * depositRate * 100) / 100;

	const [prevDetail, setPrevDetail] = useState(detail);
	const [viewing, setViewing] = useState(current.n);
	const [recorded, setRecorded] = useState(quote.status === "paid");
	const [recordedAmount, setRecordedAmount] = useState<number>(deposit);
	const [invoiceNumber, setInvoiceNumber] = useState<string | null>(detail.invoiceNumber);
	const [cancelled, setCancelled] = useState(quote.status === "cancelled");
	const [cancelling, setCancelling] = useState(false);
	const [cancelReason, setCancelReason] = useState("");
	const [depositInput, setDepositInput] = useState(() => formatEditableAmount(deposit));
	const [depositMethod, setDepositMethod] = useState<PaymentMethod>("transfer");
	const [transferRef, setTransferRef] = useState("");
	const [paidOn, setPaidOn] = useState(() => dayjs().format("YYYY-MM-DD"));
	const [submitting, setSubmitting] = useState(false);
	const [resending, setResending] = useState(false);
	const [extraActivity, setExtraActivity] = useState<QuoteDetail["activity"]>([]);

	if (detail !== prevDetail) {
		setPrevDetail(detail);
		setViewing(current.n);
		setRecorded(quote.status === "paid");
		setInvoiceNumber(detail.invoiceNumber);
		setCancelled(quote.status === "cancelled");
		setExtraActivity([]);
	}

	const version = versions.find((v) => v.n === viewing) ?? current;
	const isCurrent = version.n === current.n;
	const sub = subtotal(version.lines);
	const vat = sub * detail.vatRate;
	const total = sub + vat;
	const balance = Math.max(0, Math.round((currentTotal - recordedAmount) * 100) / 100);
	const vatPercentLabel = +(detail.vatRate * 100).toFixed(2);

	const status = cancelled
		? QUOTE_STATUS.cancelled
		: !isCurrent
			? { label: "Superseded", tone: "neutral" as const }
			: recorded
				? QUOTE_STATUS.paid
				: QUOTE_STATUS[quote.status];

	const canTakeDeposit =
		isCurrent &&
		!recorded &&
		!cancelled &&
		(quote.status === "sent" || quote.status === "expiring");
	const activity = [...detail.activity, ...extraActivity];

	const handleResend = async () => {
		if (resending) return;
		setResending(true);
		try {
			const res = await resendQuoteEmailAction(quote.id);
			if (!res.ok) {
				toast.error(res.message);
				return;
			}
			setExtraActivity((a) => [
				...a,
				{
					when: "Just now",
					what: `Quote v${current.n} resent to ${res.data.to}`,
					detail: "from this page",
				},
			]);
			toast.success(`v${current.n} emailed to ${res.data.to}.`);
		} finally {
			setResending(false);
		}
	};

	const handleRecordDeposit = async () => {
		if (submitting) return;
		const parsedAmount = parseAmount(depositInput);
		if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
			toast.error("Enter a deposit amount greater than ₦0.");
			return;
		}
		if (parsedAmount > currentTotal) {
			toast.error(`Deposit can't exceed the quote total (${formatNaira(currentTotal)}).`);
			return;
		}
		setSubmitting(true);
		try {
			const result = await recordQuoteDepositAction({
				quoteNumber: quote.id,
				versionNumber: current.n,
				amount: parsedAmount,
				method: depositMethod,
				reference: transferRef,
				paidOn,
			});
			if (!result.ok) {
				toast.error(result.message);
				return;
			}
			setRecordedAmount(parsedAmount);
			setInvoiceNumber(result.data.invoiceNumber);
			setRecorded(true);
			setExtraActivity((a) => [
				...a,
				{
					when: "Just now",
					what: `Deposit recorded on v${current.n}`,
					detail: `${formatNaira(parsedAmount)} · invoice ${result.data.invoiceNumber}`,
				},
			]);
			toast.success(`Deposit recorded. Invoice ${result.data.invoiceNumber} created.`);
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<PageWrapper>
			<div className="print:hidden">
				<PageTitle
					breadcrumbs={[{ label: "Quotes", href: "/quotes" }, { label: quote.id }]}
					pageTitle={quote.client}
					badge={{ label: status.label, variant: status.tone }}
					pageDescription={`${quote.id} · v${version.n} · Prepared by ${quote.createdBy} · ${detail.validityLine}`}
					actions={
						<>
							{(contact.whatsapp || contact.email || contact.phone) && (
								<FollowUpMenu
									client={quote.client}
									email={contact.email}
									whatsapp={contact.whatsapp}
									phone={contact.phone}
									phoneLabel={contact.phoneLabel}
									subject={`Your ${brandName} quote ${quote.id}`}
									message={
										whatsappTemplate
											? fillMessageTemplate(whatsappTemplate, {
													"client first name": quote.client.split(" ")[0],
													"quote number": quote.id,
													"valid until": quote.validUntilLabel,
													"prepared by": quote.createdBy,
													link: "",
												})
											: `Hi ${quote.client.split(" ")[0]}, following up on your ${brandName} quote ${quote.id}.`
									}
									emailBody={[
										`Hi ${quote.client.split(" ")[0]}, following up on your ${brandName} quote ${quote.id} (valid until ${quote.validUntilLabel}).`,
										emailSignature.trim(),
									]
										.filter(Boolean)
										.join("\n\n")}
									size="md"
									onFollowed={async () => {
										const result = await logQuoteFollowUpAction(quote.id);
										if (!result.ok) {
											toast.error(result.message);
											return;
										}
										setExtraActivity((a) => [
											...a,
											{
												when: "Just now",
												what: "Follow-up logged",
												detail: "from this page",
											},
										]);
										toast.success(
											"Follow-up logged in the activity for this quote.",
										);
									}}
								/>
							)}
							<Button onClick={() => window.print()}>
								<Printer />
								Print / Save PDF
							</Button>
							<Menu
								label="More actions for this quote"
								triggerClassName={buttonClasses({
									variant: "secondary",
									icon: true,
								})}
								trigger={<MoreHorizontal aria-hidden="true" />}
							>
								{canResend && (
									<MenuItem
										onSelect={handleResend}
										disabled={!contact.email || cancelled || resending}
									>
										<Send aria-hidden="true" />
										{resending ? "Sending…" : `Resend v${current.n} to client`}
									</MenuItem>
								)}
								<MenuItem onSelect={() => window.print()}>
									<Printer aria-hidden="true" />
									Print / Save PDF
								</MenuItem>
								{canCancel && (
									<>
										<div role="separator" className="my-1 h-px bg-line" />
										<MenuItem
											tone="danger"
											onSelect={() => setCancelling(true)}
											disabled={cancelled || recorded}
										>
											<Ban aria-hidden="true" />
											Cancel quote
										</MenuItem>
									</>
								)}
							</Menu>
						</>
					}
				/>
			</div>

			<div className="hidden flex-col gap-1 border-b border-line pb-4 print:flex">
				<span className="text-overline font-bold text-fg-secondary uppercase">
					{brandName} · Quote {quote.id} · v{version.n}
				</span>
				<h1 className="text-h2">{quote.client}</h1>
				<span className="text-small text-fg-tertiary">{detail.validityLine}</span>
			</div>

			{versions.length > 1 && (
				<div className="flex flex-wrap items-center gap-3 print:hidden">
					<span className="text-overline text-fg-tertiary uppercase">Version</span>
					<SegmentedControl
						label="Quote version"
						value={String(viewing)}
						onChange={(v) => setViewing(Number(v))}
						options={versions.map((v) => ({
							value: String(v.n),
							label: `v${v.n} ${v.n === current.n ? "· Current" : "· Superseded"}`,
						}))}
					/>
				</div>
			)}

			{!isCurrent && (
				<div className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-subtle px-4 py-3 text-body text-fg print:hidden">
					<Clock aria-hidden="true" className="size-5 shrink-0 text-fg-secondary" />
					<span className="min-w-0 flex-1 basis-60">
						Superseded by v{current.n}. The client can&apos;t accept this version and no
						deposit can be recorded against it.
					</span>
					<Button size="sm" onClick={() => setViewing(current.n)}>
						View v{current.n}
					</Button>
				</div>
			)}

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start print:block">
				<div className="flex min-w-0 flex-col gap-6">
					{isCurrent && version.changes && (
						<Card className="print:hidden">
							<h2>What changed from v{version.n - 1}</h2>
							<ul className="flex flex-col">
								{version.changes.map((c) => (
									<li
										key={c.text}
										className="flex flex-wrap items-center gap-3 border-t border-line py-3 first:border-t-0 first:pt-0"
									>
										<Badge variant={c.tone}>{c.tag}</Badge>
										<span className="min-w-0 flex-1 basis-60 text-body text-fg">
											{c.text}
										</span>
										<span className="text-body font-bold whitespace-nowrap text-fg tabular">
											{c.amount}
										</span>
									</li>
								))}
							</ul>
							{version.changeNote && (
								<p className="text-small text-fg-tertiary">{version.changeNote}</p>
							)}
						</Card>
					)}

					<Card>
						<h2>Items</h2>
						<Table className="min-w-130 [&_th]:bg-transparent">
							<thead>
								<tr>
									<th scope="col">Item</th>
									<th scope="col" className="text-end">
										Qty
									</th>
									<th scope="col" className="text-end">
										Unit price
									</th>
									<th scope="col" className="text-end">
										Amount
									</th>
								</tr>
							</thead>
							<tbody>
								{version.lines.map((l, idx) => (
									<tr key={`${l.name}-${idx}`}>
										<td className="align-top">
											<span className="flex flex-col">
												<span className="font-bold text-fg">{l.name}</span>
												<span className="text-small text-fg-tertiary">
													{l.desc}
												</span>
											</span>
										</td>
										<td className="text-end align-top tabular">{l.qty}</td>
										<td className="text-end align-top whitespace-nowrap tabular">
											{formatNaira(l.unit)}
										</td>
										<td className="text-end align-top font-bold whitespace-nowrap text-fg tabular">
											{formatNaira(l.qty * l.unit)}
										</td>
									</tr>
								))}
							</tbody>
						</Table>
						<div className="flex justify-end">
							<dl className="flex w-80 max-w-full flex-col gap-2">
								<div className="flex justify-between gap-3 text-body">
									<dt className="text-fg-secondary">Subtotal</dt>
									<dd className="tabular">{formatNaira(sub)}</dd>
								</div>
								<div className="flex justify-between gap-3 text-body">
									<dt className="text-fg-secondary">VAT ({vatPercentLabel}%)</dt>
									<dd className="tabular">{formatNaira(vat)}</dd>
								</div>
								<div className="flex items-baseline justify-between gap-3 border-t border-line pt-2 font-bold">
									<dt>Total</dt>
									<dd className="font-display text-total tabular">
										{formatNaira(total)}
									</dd>
								</div>
							</dl>
						</div>
					</Card>

					<Card className="print:hidden">
						<h2>Activity</h2>
						<ul className="flex flex-col">
							{activity.map((a, i) => (
								<li
									key={`${a.when}-${i}`}
									className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0"
								>
									<span className="w-34 shrink-0 text-small text-fg-tertiary">
										{a.when}
									</span>
									<span className="min-w-0 flex-1 basis-60 text-body">
										<strong className="text-fg">{a.what}</strong>{" "}
										<span className="text-fg-secondary">{a.detail}</span>
									</span>
								</li>
							))}
						</ul>
					</Card>
				</div>

				<aside
					aria-label="Quote summary"
					className="flex min-w-0 flex-col gap-6 print:hidden"
				>
					<Card>
						<h2>Versions</h2>
						<ul className="flex flex-col">
							{versions.map((v) => (
								<li
									key={v.n}
									className="flex items-start gap-3 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0"
								>
									<span
										aria-hidden="true"
										className={`grid size-6 shrink-0 place-items-center rounded-full text-small font-bold ${v.n === current.n ? "bg-accent text-on-accent" : "bg-subtle text-fg-secondary"}`}
									>
										{v.n}
									</span>
									<span className="flex min-w-0 flex-1 flex-col">
										<strong className="text-fg">
											v{v.n} · {v.n === current.n ? "Current" : "Superseded"}
										</strong>
										<span className="text-small text-fg-tertiary">
											{v.sentLine} ·{" "}
											{formatNaira(subtotal(v.lines) * (1 + detail.vatRate))}
										</span>
									</span>
								</li>
							))}
						</ul>
						{versions.length > 1 && (
							<p className="text-small text-fg-tertiary">
								A new version keeps the quote number, resets the validity window and
								replaces the version the client can accept. Only the current version
								can take a deposit.
							</p>
						)}
					</Card>

					{canTakeDeposit &&
						(canRecordDeposit ? (
							<Card className="gap-4">
								<div className="flex flex-col gap-1">
									<h2>Record deposit on v{current.n}</h2>
									<p className="text-small text-fg-tertiary">
										Confirm the payment has landed before recording it.
										Recording creates the invoice and unlocks production.
									</p>
								</div>
								<div className="flex flex-col gap-1 rounded-md bg-accent-subtle p-3">
									<div className="flex justify-between gap-3 font-bold text-accent-fg">
										<span>Deposit due ({Math.round(depositRate * 100)}%)</span>
										<span className="tabular">{formatNaira(deposit)}</span>
									</div>
									<span className="text-small text-fg-secondary">
										Total {formatNaira(currentTotal)}. The deposit rate is set
										in <Link href="/settings/tax">Settings</Link>; this quote
										keeps the rate it was sent with.
									</span>
								</div>
								<Input
									label="Amount received (₦)"
									value={depositInput}
									onChange={(e) => setDepositInput(e.target.value)}
									inputMode="decimal"
									hint={`Expected ${formatNaira(deposit)}; up to ${formatNaira(currentTotal)}.`}
								/>
								<DateField
									label="Date received"
									max={dayjs().format("YYYY-MM-DD")}
									value={paidOn}
									onChange={setPaidOn}
								/>
								<Select
									label="Payment method"
									value={depositMethod}
									onChange={(e) =>
										setDepositMethod(e.target.value as PaymentMethod)
									}
								>
									{(
										Object.entries(PAYMENT_METHOD_LABELS) as [
											PaymentMethod,
											string,
										][]
									).map(([val, label]) => (
										<option key={val} value={val}>
											{label}
										</option>
									))}
								</Select>
								<Input
									label="Transfer / receipt reference"
									placeholder="From the bank alert or receipt"
									value={transferRef}
									onChange={(e) => setTransferRef(e.target.value)}
								/>
								<Button
									variant="primary"
									className="w-full"
									disabled={submitting}
									onClick={handleRecordDeposit}
								>
									{submitting ? "Recording…" : "Record deposit"}
								</Button>
							</Card>
						) : (
							<Card>
								<h2>Deposit</h2>
								<p className="text-body text-fg-secondary">
									Accounting records the {Math.round(depositRate * 100)}% deposit
									({formatNaira(deposit)}) once the transfer lands.
								</p>
							</Card>
						))}

					{isCurrent && recorded && !cancelled && (
						<>
							<section
								role="status"
								className="flex flex-col gap-1 rounded-lg border border-success-line bg-success-subtle p-5"
							>
								<h2 className="text-success-fg">Deposit recorded</h2>
								<p className="text-body text-fg">
									{invoiceNumber
										? `Invoice ${invoiceNumber} issued.`
										: "Invoice created."}{" "}
									{balance > 0
										? `Estimated balance of ${formatNaira(balance)} before delivery.`
										: "Paid in full."}
								</p>
							</section>
							<Card>
								<h2>Order progress</h2>
								<ul className="flex flex-col gap-3 text-body">
									<li className="flex gap-3">
										<Check
											aria-hidden="true"
											className="mt-0.5 size-5 shrink-0 text-success-fg"
										/>
										<span>
											<strong className="text-fg">
												{invoiceNumber
													? `Invoice ${invoiceNumber} issued`
													: "Invoice issued"}
											</strong>
											<br />
											<span className="text-fg-secondary">
												Deposit logged and ready for balance payments
											</span>
										</span>
									</li>
									<li className="flex gap-3">
										{detail.jobCardNumber ? (
											<Check
												aria-hidden="true"
												className="mt-0.5 size-5 shrink-0 text-success-fg"
											/>
										) : (
											<Wrench
												aria-hidden="true"
												className="mt-0.5 size-5 shrink-0 text-accent-fg"
											/>
										)}
										<span>
											<strong className="text-fg">
												{detail.jobCardNumber
													? `Job card ${detail.jobCardNumber} started`
													: "Ready for production"}
											</strong>
											<br />
											<span className="text-fg-secondary">
												{detail.jobCardNumber
													? "Production is tracking hours and parts on this job card."
													: "Production has been notified to start the job card and reserve stock."}
											</span>
										</span>
									</li>
								</ul>
								<div className="flex flex-wrap gap-2">
									{canOpenInvoices && (
										<LinkButton
											href={
												invoiceNumber
													? `/invoices/${encodeURIComponent(invoiceNumber)}`
													: "/invoices"
											}
											size="sm"
										>
											<FileText />
											{invoiceNumber
												? `Open ${invoiceNumber}`
												: "View invoices"}
										</LinkButton>
									)}
									{canOpenWorkOrders && (
										<LinkButton
											href={
												detail.jobCardNumber
													? `/work-orders/${encodeURIComponent(detail.jobCardNumber)}`
													: "/work-orders"
											}
											size="sm"
										>
											<Wrench />
											{detail.jobCardNumber
												? `Open ${detail.jobCardNumber}`
												: "Job cards"}
										</LinkButton>
									)}
								</div>
							</Card>
						</>
					)}
				</aside>
			</div>

			{cancelling && (
				<ConfirmDialog
					title={`Cancel ${quote.id}?`}
					confirmLabel={submitting ? "Cancelling…" : "Cancel quote"}
					cancelLabel="Keep quote"
					busy={submitting}
					onCancel={() => {
						if (!submitting) setCancelling(false);
					}}
					onConfirm={async () => {
						if (submitting) return;
						setSubmitting(true);
						try {
							const result = await cancelQuoteAction({
								quoteNumber: quote.id,
								reason: cancelReason,
							});
							if (!result.ok) {
								toast.error(result.message);
								return;
							}
							setCancelling(false);
							setCancelled(true);
							setExtraActivity((a) => [
								...a,
								{
									when: "Just now",
									what: "Quote cancelled",
									detail: cancelReason || "from this page",
								},
							]);
							toast.success("Quote cancelled.");
						} finally {
							setSubmitting(false);
						}
					}}
				>
					<div className="flex flex-col gap-4">
						<p>
							{quote.client.split(" ")[0]} can no longer accept any version of this
							quote. The quote stays in the records as Cancelled.
						</p>
						<Textarea
							label="Reason"
							placeholder="e.g. Client chose another supplier, budget changed…"
							value={cancelReason}
							onChange={(e) => setCancelReason(e.target.value)}
						/>
					</div>
				</ConfirmDialog>
			)}
		</PageWrapper>
	);
}
