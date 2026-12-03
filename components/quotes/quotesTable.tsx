"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dayjs from "dayjs";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteDraftQuoteAction } from "@/app/(dashboard)/quotes/actions";
import { LinkButton } from "@/components/common/buttons";
import { ConfirmDialog } from "@/components/common/modal";
import {
	DataTable,
	ExportMenu,
	StatusBadge,
	TableState,
	TableToolbar,
	exportRows,
	useTableRows,
	type ColumnDef,
	type ExportColumn,
	type ExportFormat,
} from "@/components/tables";
import { formatNaira } from "@/lib/currency";
import { QUOTE_STATUS, type Quote, type QuoteStatus } from "@/lib/quotes";

const exportColumns: ExportColumn<Quote>[] = [
	{ header: "Quote number", value: (r) => r.id },
	{ header: "Client", value: (r) => r.client },
	{ header: "Items", value: (r) => r.items },
	{ header: "Total (₦)", value: (r) => r.total, kind: "money" },
	{ header: "Status", value: (r) => QUOTE_STATUS[r.status].label },
	{ header: "Valid until", value: (r) => dayjs(r.validUntil).toDate(), kind: "date" },
	{ header: "Created by", value: (r) => r.createdBy },
];

export const quoteColumns: ColumnDef<Quote>[] = [
	{
		key: "quote",
		header: "Client and quote",
		cell: (r) => (
			<span className="flex flex-col">
				<Link
					href={`/quotes/${r.id}`}
					className="font-bold text-fg no-underline hover:underline"
				>
					{r.client}
				</Link>
				<span className="text-small text-fg-tertiary">
					{r.id} · {r.version} · {r.items}
				</span>
			</span>
		),
	},
	{
		key: "total",
		header: "Total",
		className: "text-end",
		cell: (r) => (
			<span className="font-bold whitespace-nowrap text-fg tabular">
				{formatNaira(r.total)}
			</span>
		),
	},
	{
		key: "status",
		header: "Status",
		cell: (r) => (
			<span className="flex flex-col items-start gap-1">
				<StatusBadge tone={QUOTE_STATUS[r.status].tone}>
					{QUOTE_STATUS[r.status].label}
				</StatusBadge>
				<span className="text-small whitespace-nowrap text-fg-tertiary">
					Valid until {r.validUntilLabel} · {r.createdBy}
				</span>
			</span>
		),
	},
];

const STATUS_ORDER: QuoteStatus[] = ["draft", "sent", "expiring", "paid", "expired", "cancelled"];

export default function QuotesTable({
	initialQuotes,
	canCreate = false,
	canDeleteDraft = false,
}: {
	initialQuotes: Quote[];
	canCreate?: boolean;
	canDeleteDraft?: boolean;
}) {
	const router = useRouter();
	const [deleting, setDeleting] = useState<Quote | null>(null);
	const [busy, startTransition] = useTransition();
	const quotes = initialQuotes;

	const { rows, pagination } = useTableRows({
		tableId: "quotes",
		data: quotes,
		searchFields: ["client", "id", "items", "createdBy"],
		filters: [{ paramKey: "status", field: "status" }],
		sortOptions: [
			{ value: "total", field: "total", type: "number", direction: "desc" },
			{ value: "valid", field: "validUntil", type: "date", direction: "asc" },
		],
		rowsPerPage: 10,
	});

	const exportQuotes = async (format: ExportFormat) => {
		await exportRows(quotes, exportColumns, {
			format,
			filename: `quotes-${dayjs().format("YYYY-MM-DD")}`,
			title: "Quotes",
		});
		toast.success(`Exported ${quotes.length} quotes.`);
	};

	return (
		<>
			<DataTable
				tableId="quotes"
				columns={quoteColumns}
				rows={rows}
				pagination={pagination}
				emptyMessage="No quotes with this status. Choose another filter or start a new quote."
				emptyState={
					quotes.length === 0 ? (
						<TableState
							kind="empty"
							title="No quotes yet"
							description={
								canCreate
									? "Start a new quote to price furniture for a client and send it by email or WhatsApp."
									: "Quotes created by sales and customer care appear here."
							}
							action={
								canCreate && (
									<LinkButton href="/quotes/new" variant="primary">
										<Plus />
										New quote
									</LinkButton>
								)
							}
						/>
					) : (
						<TableState
							kind="filtered"
							title="No matching quotes"
							description="Try a different client, quote number, item, or status filter."
						/>
					)
				}
				viewAction={{ type: "link", href: (r) => `/quotes/${r.id}` }}
				rowActions={
					canDeleteDraft
						? [
								{
									label: "Delete draft",
									icon: <Trash2 aria-hidden="true" />,
									tone: "danger",
									hidden: (r) => r.status !== "draft",
									onSelect: setDeleting,
								},
							]
						: undefined
				}
				toolbar={
					<TableToolbar
						search={{ placeholder: "Client, quote number or item" }}
						filters={[
							{
								title: "Status",
								paramKey: "status",
								items: STATUS_ORDER.map((s) => ({
									label: `${QUOTE_STATUS[s].label} (${quotes.filter((r) => r.status === s).length})`,
									value: s,
								})),
							},
						]}
						sortBy={{
							title: "Sort by",
							placeholder: "Newest first",
							items: [
								{ label: "Total, highest first", value: "total" },
								{ label: "Valid until, soonest first", value: "valid" },
							],
						}}
						actions={
							<ExportMenu onExport={exportQuotes} disabled={quotes.length === 0} />
						}
					/>
				}
			/>
			{deleting && (
				<ConfirmDialog
					title={`Delete draft ${deleting.id}?`}
					confirmLabel={busy ? "Deleting…" : "Delete draft"}
					busy={busy}
					onCancel={() => {
						if (!busy) setDeleting(null);
					}}
					onConfirm={() => {
						const target = deleting;
						startTransition(async () => {
							const res = await deleteDraftQuoteAction(target.id);
							if (!res.ok) {
								toast.error(res.message);
								return;
							}
							toast.success(`Draft ${target.id} deleted.`);
							setDeleting(null);
							router.refresh();
						});
					}}
				>
					The draft for {deleting.client} and its items will be removed. It was never
					sent, so the client won&apos;t notice. This can&apos;t be undone.
				</ConfirmDialog>
			)}
		</>
	);
}
