"use client";

import { Suspense, useState } from "react";
import dayjs from "dayjs";
import { Download, Plus } from "lucide-react";
import { toast } from "sonner";
import {
	deleteExpenseAction,
	recordExpenseAction,
	updateExpenseAction,
} from "@/app/(dashboard)/finance/actions";
import { Button } from "@/components/common/buttons";
import { ConfirmDialog } from "@/components/common/modal";
import OverviewCards from "@/components/common/overViewCard";
import PageTitle from "@/components/layout/pageTitle";
import type { FinanceData } from "@/lib/data/finance";
import {
	bucketize,
	breakdown,
	buildOverview,
	describeRange,
	inRange,
	naira,
	previousRange,
	resolveRange,
	totalsOf,
	vatSummary,
	type DateRange,
	type Period,
} from "@/lib/finance";
import EntriesTable, { exportEntries, toEntryRows, type EntryRow } from "./entriesTable";
import EntriesTableSkeleton from "./entriesTableSkeleton";
import { financeTitle } from "./financeTitle";
import MoneyChart from "./moneyChart";
import PeriodBar from "./periodBar";
import RecordExpenseDrawer, {
	parseExpenseAmount,
	type ExpenseValues,
} from "./recordExpenseDrawer";
import { BreakdownCard, OwedCard, VatCard } from "./sideCards";

/**
 * The page title (with "Record expense"), the period bar and everything computed from it:
 * the figures, chart, entries and the side cards. They all follow the chosen period, so they live together here.
 */
export default function FinancePageContent({ data }: { data: FinanceData }) {
	const { today, vatRate, owed, entries: all } = data;
	const [period, setPeriod] = useState<Period>("month");
	const [custom, setCustom] = useState<DateRange>(() => ({
		start: dayjs(today).subtract(29, "day").format("YYYY-MM-DD"),
		end: today,
	}));
	const [drawer, setDrawer] = useState<{ kind: "new" } | { kind: "edit"; entry: EntryRow } | null>(
		null,
	);
	const [deleting, setDeleting] = useState<EntryRow | null>(null);
	const [deleteBusy, setDeleteBusy] = useState(false);

	const earliest = all.length > 0 ? all.reduce((min, e) => (e.date < min ? e.date : min), today) : undefined;

	const range = resolveRange(period, custom, today);
	const previous = previousRange(range);
	const current = inRange(all, range);
	const totals = totalsOf(current);
	const previousTotals = totalsOf(inRange(all, previous));
	const { buckets, grain } = bucketize(current, range);
	const rangeText = describeRange(range);

	const saveExpense = async (values: ExpenseValues) => {
		const amount = parseExpenseAmount(values.amount);
		const date = dayjs(values.date).format("YYYY-MM-DD");
		const payload = {
			date,
			category: values.category,
			amount,
			paidTo: values.paidTo,
			method: values.method,
			reference: values.reference,
			note: values.note,
		};

		const isEdit = drawer?.kind === "edit" && drawer.entry.expenseId;
		const result = isEdit
			? await updateExpenseAction(drawer.entry.expenseId!, payload)
			: await recordExpenseAction(payload);

		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setDrawer(null);
		const outside = date < range.start || date > range.end;
		toast.success(
			isEdit
				? `Updated expense of ${naira(amount)} for ${values.paidTo.trim()}.`
				: `Expense of ${naira(amount)} recorded for ${values.paidTo.trim()}.${
						outside ? " Change the period to view it." : ""
					}`,
		);
	};

	const confirmDelete = async () => {
		if (!deleting?.expenseId || deleteBusy) return;
		setDeleteBusy(true);
		try {
			const result = await deleteExpenseAction(deleting.expenseId);
			if (!result.ok) {
				toast.error(result.message);
				return;
			}
			toast.success(`Deleted ${deleting.description}.`);
			setDeleting(null);
		} finally {
			setDeleteBusy(false);
		}
	};

	const downloadReport = () =>
		exportEntries(
			toEntryRows(current),
			"csv",
			"Revenue & expenses",
			`revenue-expenses-${range.start}-to-${range.end}`,
		);

	return (
		<>
			<PageTitle
				{...financeTitle}
				actions={
					<>
						<Button onClick={downloadReport} disabled={current.length === 0}>
							<Download />
							Download report
						</Button>
						<Button variant="primary" onClick={() => setDrawer({ kind: "new" })}>
							<Plus />
							Record expense
						</Button>
					</>
				}
			/>

			<PeriodBar
				// a fresh draft of From / To each time the applied range changes
				key={`${custom.start}-${custom.end}`}
				period={period}
				onPeriodChange={setPeriod}
				range={range}
				custom={custom}
				previous={previous}
				today={today}
				earliest={earliest}
				onApplyCustom={setCustom}
			/>

			<OverviewCards
				aria-label="Revenue and expenses overview"
				items={buildOverview(totals, previousTotals)}
			/>

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
				<div className="flex min-w-0 flex-col gap-6">
					<MoneyChart buckets={buckets} grain={grain} totals={totals} />
					{/* the table keeps its search, filters and page in the URL, which needs Suspense on a static page */}
					<Suspense fallback={<EntriesTableSkeleton />}>
						<EntriesTable
							entries={current}
							rangeText={rangeText}
							exportName={`entries-${range.start}-to-${range.end}`}
							onEdit={(entry) => setDrawer({ kind: "edit", entry })}
							onDelete={setDeleting}
						/>
					</Suspense>
				</div>

				<aside
					aria-label="Breakdowns, what is owed and VAT"
					className="flex min-w-0 flex-col gap-6"
				>
					<BreakdownCard
						kind="in"
						rows={breakdown(current, "in")}
						total={totals.revenue}
						rangeText={rangeText}
					/>
					<BreakdownCard
						kind="out"
						rows={breakdown(current, "out")}
						total={totals.expenditure}
						rangeText={rangeText}
					/>
					<OwedCard owed={owed} />
					<VatCard vat={vatSummary(current, vatRate)} vatRate={vatRate} />
				</aside>
			</div>

			{drawer && (
				<RecordExpenseDrawer
					key={drawer.kind === "edit" ? drawer.entry.id : "new"}
					today={today}
					initial={
						drawer.kind === "edit"
							? {
									date: drawer.entry.date,
									category: drawer.entry.category,
									amount: String(drawer.entry.amount),
									paidTo: drawer.entry.paidTo ?? "",
									method: drawer.entry.method ?? "transfer",
									reference: drawer.entry.reference,
									note: drawer.entry.note ?? "",
								}
							: undefined
					}
					onSave={saveExpense}
					onClose={() => setDrawer(null)}
				/>
			)}

			{deleting && (
				<ConfirmDialog
					title={`Delete ${deleting.description}?`}
					confirmLabel={deleteBusy ? "Deleting…" : "Delete expense"}
					busy={deleteBusy}
					onCancel={() => {
						if (!deleteBusy) setDeleting(null);
					}}
					onConfirm={confirmDelete}
				>
					This removes the {naira(deleting.amount)} expense recorded on{" "}
					{dayjs(deleting.date).format("D MMM YYYY")} from Revenue &amp; expenses. The
					deletion is logged in the audit trail.
				</ConfirmDialog>
			)}
		</>
	);
}
