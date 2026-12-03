"use client";

import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button, LinkButton } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { ConfirmDialog } from "@/components/common/modal";
import PageTitle from "@/components/layout/pageTitle";
import Stepper from "@/components/quotes/builder/stepper";
import { DataTable, IconButton, TableState, type ColumnDef } from "@/components/tables";
import { wholeNaira } from "@/lib/quoteBuilder";
import type { MarkupCategory, PricingChange, PricingRule } from "@/lib/pricing";
import {
	removeMarkupCategoryAction,
	saveCategoryMarkupsAction,
} from "@/app/(dashboard)/pricing/actions";
import CategoryDrawer from "./categoryDrawer";

export const pricingTitle = {
	pageTitle: "Pricing & margins",
	pageDescription:
		"Price = cost + markup, capped per category. Changes apply to new quotes; sent quotes keep their prices.",
};

/**
 * Category markups, with the Save and Discard buttons in the page title.
 * The buttons and the table share the unsaved changes, so both live here.
 */
export default function PricingContent({
	categories: initialCategories,
	rules,
	history: initialHistory,
}: {
	categories: MarkupCategory[];
	rules: PricingRule[];
	history: PricingChange[];
}) {
	const [prevInitialCategories, setPrevInitialCategories] = useState(initialCategories);
	const [rows, setRows] = useState(initialCategories);
	const [saved, setSaved] = useState<Record<string, number>>(() =>
		Object.fromEntries(initialCategories.map((c) => [c.id, c.markup])),
	);
	const [draft, setDraft] = useState<Record<string, number>>(saved);

	if (initialCategories !== prevInitialCategories) {
		setPrevInitialCategories(initialCategories);
		setRows(initialCategories);
		const nextSaved = Object.fromEntries(initialCategories.map((c) => [c.id, c.markup]));
		const nextDraft: Record<string, number> = {};
		for (const c of initialCategories) {
			const hadUnsaved = saved[c.id] !== undefined && draft[c.id] !== saved[c.id];
			nextDraft[c.id] = hadUnsaved ? draft[c.id] : c.markup;
		}
		setSaved(nextSaved);
		setDraft(nextDraft);
	}

	const [prevInitialHistory, setPrevInitialHistory] = useState(initialHistory);
	const [log, setLog] = useState(initialHistory);
	if (initialHistory !== prevInitialHistory) {
		setPrevInitialHistory(initialHistory);
		setLog(initialHistory);
	}

	const [saving, setSaving] = useState(false);
	// null = closed, "new" = adding, otherwise the category being edited
	const [drawer, setDrawer] = useState<MarkupCategory | "new" | null>(null);
	const [removing, setRemoving] = useState<MarkupCategory | null>(null);
	const [removingBusy, setRemovingBusy] = useState(false);

	const changed = rows.filter((c) => (draft[c.id] ?? c.markup) !== (saved[c.id] ?? c.markup));
	const over = rows.filter((c) => (draft[c.id] ?? c.markup) > c.ceiling);

	const save = async () => {
		if (changed.length === 0 || over.length > 0 || saving) return;
		setSaving(true);
		const result = await saveCategoryMarkupsAction(
			changed.map((c) => ({ id: c.id, markup: draft[c.id] ?? c.markup })),
		);
		setSaving(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		if (result.data.entries.length > 0) {
			setLog((l) => [...result.data.entries, ...l]);
		}
		setRows((list) => list.map((c) => ({ ...c, markup: draft[c.id] ?? c.markup })));
		setSaved(draft);
		toast.success(
			`Saved. New quotes use the new ${changed.length === 1 ? "markup" : "markups"}; sent quotes keep their prices.`,
		);
	};

	const handleCategorySaved = (cat: MarkupCategory, historyEntry: PricingChange | null) => {
		const isEdit = drawer !== null && drawer !== "new";
		setRows((list) =>
			isEdit ? list.map((c) => (c.id === cat.id ? cat : c)) : [...list, cat],
		);
		setSaved((s) => ({ ...s, [cat.id]: cat.markup }));
		setDraft((d) => ({ ...d, [cat.id]: cat.markup }));
		if (historyEntry) {
			setLog((l) => [historyEntry, ...l]);
		}
		setDrawer(null);
		toast.success(isEdit ? `Saved ${cat.name}.` : `Added ${cat.name}.`);
	};

	const handleRemoveCategory = async () => {
		if (!removing || removingBusy) return;
		setRemovingBusy(true);
		const result = await removeMarkupCategoryAction(removing.id);
		setRemovingBusy(false);

		if (!result.ok) {
			toast.error(result.message);
			return;
		}

		const removedId = removing.id;
		const removedName = removing.name;
		setRows((list) => list.filter((c) => c.id !== removedId));
		setSaved((s) => {
			const next = { ...s };
			delete next[removedId];
			return next;
		});
		setDraft((d) => {
			const next = { ...d };
			delete next[removedId];
			return next;
		});
		setLog((l) => [result.data.historyEntry, ...l]);
		setRemoving(null);
		setDrawer(null);
		toast.success(`Removed ${removedName}.`);
	};

	const columns: ColumnDef<MarkupCategory>[] = [
		{
			key: "name",
			header: "Category",
			cell: (c) => <span className="font-bold text-fg">{c.name}</span>,
		},
		{
			key: "types",
			header: "Furniture types",
			className: "text-end",
			cell: (c) => <span className="tabular">{c.types}</span>,
		},
		{
			key: "markup",
			header: "Markup",
			cell: (c) => {
				const pct = draft[c.id] ?? c.markup;
				const base = saved[c.id] ?? c.markup;
				const isOver = pct > c.ceiling;
				return (
					<span className="flex flex-col items-start gap-1">
						<Stepper
							value={pct}
							format={(n) => `${n}%`}
							tone={isOver ? "over" : pct !== base ? "changed" : "default"}
							onChange={(n) => setDraft((d) => ({ ...d, [c.id]: Math.max(0, n) }))}
							decreaseLabel={`Lower ${c.name} markup`}
							increaseLabel={`Raise ${c.name} markup`}
						/>
						{isOver && (
							<span className="text-small text-danger-fg">
								Above the {c.ceiling}% ceiling
							</span>
						)}
					</span>
				);
			},
		},
		{
			key: "ceiling",
			header: "Ceiling",
			className: "text-end",
			cell: (c) => <span className="tabular">{c.ceiling}%</span>,
		},
		{
			key: "example",
			header: "Example",
			cell: (c) => {
				if (c.exampleCost <= 0) {
					return <span className="text-small text-fg-tertiary">—</span>;
				}
				const pct = draft[c.id] ?? c.markup;
				return (
					<span className="text-small whitespace-nowrap text-fg-secondary tabular">
						Cost {wholeNaira(c.exampleCost)} → price{" "}
						{wholeNaira(c.exampleCost * (1 + pct / 100))}
					</span>
				);
			},
		},
		{
			key: "actions",
			header: <span className="sr-only">Actions</span>,
			className: "w-12 text-end",
			cell: (c) => (
				<IconButton aria-label={`Edit ${c.name}`} title="Edit" onClick={() => setDrawer(c)}>
					<Pencil aria-hidden="true" />
				</IconButton>
			),
		},
	];

	return (
		<>
			<PageTitle
				{...pricingTitle}
				actions={
					<>
						<Button
							disabled={changed.length === 0 || saving}
							onClick={() => setDraft(saved)}
						>
							Discard changes
						</Button>
						<Button
							variant="primary"
							disabled={changed.length === 0 || over.length > 0 || saving}
							title={over.length > 0 ? "A markup is above its ceiling" : undefined}
							onClick={save}
						>
							{saving ? "Saving…" : "Save changes"}
						</Button>
					</>
				}
			/>

			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
				<DataTable
					tableId="markups"
					columns={columns}
					rows={rows}
					emptyState={
						<TableState
							kind="empty"
							title="No markup categories yet"
							description="Add categories like Seating, Tables, or Beds to set default markups and ceilings for furniture types and quotes."
							action={
								<Button variant="primary" onClick={() => setDrawer("new")}>
									<Plus aria-hidden="true" />
									Add category
								</Button>
							}
						/>
					}
					toolbar={
						<div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
							<div className="flex flex-col gap-1">
								<h2>Category markups</h2>
								<p className="text-small text-fg-tertiary">
									Accounting, the MD and the GM can change these. Every change is
									logged.
								</p>
							</div>
							<Button size="sm" onClick={() => setDrawer("new")}>
								<Plus aria-hidden="true" />
								Add category
							</Button>
						</div>
					}
				/>

				<aside
					aria-label="Pricing rules and history"
					className="flex min-w-0 flex-col gap-6"
				>
					<Card className="gap-0">
						<h2 className="mb-2">Quote rules</h2>
						<dl className="flex flex-col">
							{rules.map((r) => (
								<div
									key={r.label}
									className="flex items-baseline gap-3 border-t border-line py-3 first:border-t-0"
								>
									<dt className="flex flex-1 flex-col">
										<strong className="text-fg">{r.label}</strong>
										<span className="text-small text-fg-tertiary">{r.who}</span>
									</dt>
									<dd className="font-bold whitespace-nowrap text-fg tabular">
										{r.value}
									</dd>
								</div>
							))}
						</dl>
						<div className="pt-3">
							<LinkButton href="/settings/tax" size="sm">
								Change in Settings
							</LinkButton>
						</div>
					</Card>

					<Card className="gap-0">
						<h2 className="mb-2">Change history</h2>
						{log.length === 0 ? (
							<p className="py-3 text-small text-fg-tertiary">
								No pricing changes logged yet.
							</p>
						) : (
							<ul className="flex flex-col">
								{log.map((h, i) => (
									<li
										key={`${h.what}-${h.who}-${i}`}
										className="flex flex-col border-t border-line py-3 first:border-t-0"
									>
										<strong className="text-fg">{h.what}</strong>
										<span className="text-small text-fg-tertiary">{h.who}</span>
									</li>
								))}
							</ul>
						)}
					</Card>
				</aside>
			</div>

			{drawer !== null && (
				<CategoryDrawer
					key={drawer === "new" ? "new" : drawer.id}
					category={drawer === "new" ? undefined : drawer}
					onSaved={handleCategorySaved}
					onRemove={drawer !== "new" ? () => setRemoving(drawer) : undefined}
					onClose={() => setDrawer(null)}
				/>
			)}

			{removing && (
				<ConfirmDialog
					title={`Remove ${removing.name}?`}
					confirmLabel="Remove category"
					busy={removingBusy}
					onConfirm={handleRemoveCategory}
					onCancel={() => {
						if (!removingBusy) setRemoving(null);
					}}
				>
					This removes the markup category from the pricing table. The change is logged in
					the pricing history.
				</ConfirmDialog>
			)}
		</>
	);
}
