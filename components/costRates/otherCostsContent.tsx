"use client";

import { useMemo, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { Chip } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { ConfirmDialog } from "@/components/common/modal";
import { controlClass } from "@/components/forms/input";
import PageTitle from "@/components/layout/pageTitle";
import { DataTable, IconButton, TableState, type ColumnDef } from "@/components/tables";
import { cn } from "@/lib/cn";
import type { CostItem } from "@/lib/costRates";
import { wholeNaira } from "@/lib/quoteBuilder";
import {
	removeCostItemAction,
	saveContingencyAction,
} from "@/app/(dashboard)/cost-rates/actions";
import { costRatesTitle } from "./costRatesTitle";
import CostItemDrawer from "./costItemDrawer";
import CostRatesTabs from "./costRatesTabs";

type ContingencyForm = { percent: string };

const parsePercent = (v: string) => {
	const cleaned = String(v ?? "").trim();
	if (!cleaned) return NaN;
	const n = Number(cleaned);
	return Number.isFinite(n) ? n : NaN;
};

export const costItemColumns = (onEdit?: (item: CostItem) => void): ColumnDef<CostItem>[] => [
	{
		key: "name",
		header: "Cost item",
		cell: (c) => (
			<span className="flex flex-col">
				<span className="font-bold text-fg">{c.name}</span>
				{c.note && <span className="text-small text-fg-tertiary">{c.note}</span>}
			</span>
		),
	},
	{ key: "type", header: "Type", cell: (c) => <Chip>{c.type}</Chip> },
	{ key: "per", header: "Charged" },
	{
		key: "amount",
		header: "Amount",
		className: "text-end",
		cell: (c) => (
			<span className="font-bold whitespace-nowrap text-fg tabular">
				{c.amount ? wholeNaira(c.amount) : "Quoted per project"}
			</span>
		),
	},
	{
		key: "actions",
		header: <span className="sr-only">Actions</span>,
		className: "w-12 text-end",
		cell: (c) => (
			<IconButton aria-label={`Edit ${c.name}`} title="Edit" onClick={() => onEdit?.(c)}>
				<Pencil aria-hidden="true" />
			</IconButton>
		),
	},
];

/** The Other costs tab: standard cost items and the contingency. They share the title's "Add cost item" button. */
export default function OtherCostsContent({
	initialItems,
	initialContingency,
}: {
	initialItems: CostItem[];
	initialContingency: number;
}) {
	const [prevInitialItems, setPrevInitialItems] = useState(initialItems);
	const [items, setItems] = useState(initialItems);
	if (initialItems !== prevInitialItems) {
		setPrevInitialItems(initialItems);
		setItems(initialItems);
	}

	// null = closed, "new" = adding, otherwise the item being edited
	const [drawer, setDrawer] = useState<CostItem | "new" | null>(null);
	const [removing, setRemoving] = useState<CostItem | null>(null);
	const [removingBusy, setRemovingBusy] = useState(false);
	const [savingContingency, setSavingContingency] = useState(false);

	const contingencyValues = useMemo<ContingencyForm>(
		() => ({ percent: String(initialContingency) }),
		[initialContingency],
	);

	const {
		register,
		handleSubmit,
		control,
		reset,
		formState: { errors },
	} = useForm<ContingencyForm>({
		mode: "onTouched",
		values: contingencyValues,
	});

	const watchedPercent = useWatch({ control, name: "percent" }) ?? String(initialContingency);
	const parsedPercent = parsePercent(watchedPercent);
	const previewPercent = Number.isNaN(parsedPercent)
		? 0
		: Math.min(100, Math.max(0, parsedPercent));

	const editing = drawer && drawer !== "new" ? drawer : undefined;

	const handleSaveContingency = async (values: ContingencyForm) => {
		if (savingContingency) return;
		const nextPercent = parsePercent(values.percent);
		setSavingContingency(true);
		const result = await saveContingencyAction({ percent: nextPercent });
		setSavingContingency(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		reset({ percent: String(nextPercent) });
		toast.success(
			"Saved. New quotes use these rates from now on; quotes already sent keep theirs.",
		);
	};

	const handleRemoveItem = async () => {
		if (!removing || removingBusy) return;
		setRemovingBusy(true);
		const result = await removeCostItemAction(removing.id);
		setRemovingBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setItems((list) => list.filter((c) => c.id !== removing.id));
		toast.success(`${removing.name} removed.`);
		setRemoving(null);
		setDrawer(null);
	};

	return (
		<>
			<PageTitle
				{...costRatesTitle}
				actions={
					<Button variant="primary" onClick={() => setDrawer("new")}>
						<Plus />
						Add cost item
					</Button>
				}
			/>
			<CostRatesTabs active="other" />

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
				<div className="flex min-w-0 flex-col gap-3">
					<DataTable
						tableId="cost-items"
						columns={costItemColumns(setDrawer)}
						rows={items}
						toolbar={
							<div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
								<h2 className="flex-1">Standard cost items</h2>
								<span className="text-small text-fg-tertiary">
									Picked on furniture types and quotes
								</span>
							</div>
						}
						emptyState={
							<TableState
								kind="empty"
								title="No standard cost items yet"
								description="Add items like wrapping, delivery, or site visits so they can be picked on furniture types and quotes in one click."
							/>
						}
					/>
					<p className="text-small text-fg-tertiary">
						Direct costs belong to one piece or project, like delivery or a third
						party&apos;s work. Indirect costs support the project without being part of
						the piece, like a site visit.
					</p>
				</div>

				<aside aria-label="Contingency" className="flex min-w-0 flex-col gap-6">
					<Card className="gap-4">
						<h2>Contingency for unplanned costs</h2>
						<form
							onSubmit={handleSubmit(handleSaveContingency)}
							className="flex flex-col gap-4"
							noValidate
						>
							<label className="flex flex-col gap-2">
								<span className="text-body font-bold">
									Added to every quote&apos;s cost
								</span>
								<span className="relative flex items-center">
									<input
										inputMode="decimal"
										aria-invalid={!!errors.percent || undefined}
										className={cn(
											controlClass,
											"h-10 pe-8 tabular",
											errors.percent && "border-danger-fg",
										)}
										{...register("percent", {
											required: "Enter a percentage between 0 and 100",
											validate: (v) => {
												const n = parsePercent(v);
												if (Number.isNaN(n) || n < 0 || n > 100) {
													return "Contingency must be between 0% and 100%";
												}
												return true;
											},
										})}
									/>
									<span
										aria-hidden="true"
										className="pointer-events-none absolute end-3 text-fg-tertiary"
									>
										%
									</span>
								</span>
								<small
									className={cn(
										"text-small",
										errors.percent ? "text-danger-fg" : "text-fg-tertiary",
									)}
								>
									{errors.percent?.message ??
										"A percentage of the total cost, before markup. Covers breakages, price rises and rework."}
								</small>
							</label>
							<p className="text-small text-fg-tertiary">
								On a ₦1,000,000 cost, {previewPercent}% adds{" "}
								{wholeNaira((1000000 * previewPercent) / 100)}.
							</p>
							<Button
								type="submit"
								variant="primary"
								className="self-start"
								disabled={savingContingency}
							>
								{savingContingency ? "Saving…" : "Save"}
							</Button>
						</form>
					</Card>
				</aside>
			</div>

			{drawer && (
				<CostItemDrawer
					key={editing?.id ?? "new"}
					item={editing}
					onClose={() => setDrawer(null)}
					onRemove={editing ? () => setRemoving(editing) : undefined}
					onSaved={(saved) => {
						setItems((list) =>
							editing
								? list.map((c) => (c.id === saved.id ? saved : c))
								: [...list, saved],
						);
						setDrawer(null);
						toast.success(editing ? `${saved.name} saved.` : `${saved.name} added.`);
					}}
				/>
			)}

			{removing && (
				<ConfirmDialog
					title={`Remove ${removing.name}?`}
					confirmLabel={removingBusy ? "Removing…" : "Remove cost item"}
					busy={removingBusy}
					onCancel={() => setRemoving(null)}
					onConfirm={handleRemoveItem}
				>
					It will no longer appear as a standard option on new furniture types or quotes.
					Existing furniture types and quotes already using it keep their saved amount.
				</ConfirmDialog>
			)}
		</>
	);
}
