"use client";

import { useMemo, useState, useTransition } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import {
	addCostRequestImagesAction,
	approveCostRequestAction,
	declineCostRequestAction,
	postCostRequestMessageAction,
	reopenCostRequestAction,
} from "@/app/(dashboard)/cost-requests/actions";
import { Card } from "@/components/common/card";
import { FormField } from "@/components/forms";
import type { FormFieldConfig } from "@/components/forms/types";
import PageTitle from "@/components/layout/pageTitle";
import { TableState } from "@/components/tables";
import {
	firstName,
	fixDefaults,
	fixKey,
	naira,
	resolutionsFrom,
	reviewOf,
	type CostRequest,
	type DeclineReason,
	type FixValues,
} from "@/lib/costRequests";
import type { Inventory } from "@/lib/inventory";
import type { SupplierCatalog } from "@/lib/suppliers";
import RequestDetail from "./requestDetail";
import RequestList, { type ListFilter } from "./requestList";

export const costRequestsTitle = {
	pageTitle: "Cost requests",
	pageDescription:
		"Custom designs the parts agent couldn't fully match. Check what it flagged, then approve the parts list. Aim to reply within 1 working day.",
};

/** The request list and the one being reviewed. Requests come from the server; actions refresh them. */
export default function CostRequestsPageContent({
	requests,
	inventory,
	catalog,
	now,
	canReview,
	initialRequestId,
}: {
	requests: CostRequest[];
	inventory: Inventory;
	catalog: SupplierCatalog;
	/** ISO date-time, for "3 hours ago". */
	now: string;
	/** True for procurement/MD/GM reviewers; false for requesters viewing their own requests. */
	canReview: boolean;
	/** From ?request=, e.g. when opened from a notification or AI Agent run. */
	initialRequestId?: string;
}) {
	const initialMatch = initialRequestId
		? requests.find((r) => r.id === initialRequestId)
		: undefined;

	const [filter, setFilter] = useState<ListFilter>(() =>
		initialMatch && initialMatch.status !== "open" ? "" : "open",
	);
	const [selected, setSelected] = useState<string | null>(
		() =>
			initialMatch?.id ??
			requests.find((r) => r.status === "open")?.id ??
			requests[0]?.id ??
			null,
	);
	const [prevInitialRequestId, setPrevInitialRequestId] = useState(initialRequestId);
	if (initialRequestId !== prevInitialRequestId) {
		setPrevInitialRequestId(initialRequestId);
		const match = initialRequestId
			? requests.find((r) => r.id === initialRequestId)
			: undefined;
		if (match) {
			setSelected(match.id);
			if (match.status !== "open" && filter === "open") {
				setFilter("");
			}
		}
	}

	const [focus, setFocus] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();

	const fallbackSupplierId = catalog.suppliers[0]?.id ?? "";
	const defaultFixValues = useMemo(
		() => fixDefaults(requests, fallbackSupplierId),
		[requests, fallbackSupplierId],
	);

	// Procurement's choices for every flagged part, kept while switching between requests.
	// New requests from a refresh get their defaults; choices already made are kept.
	const form = useForm<FixValues>({
		mode: "onTouched",
		values: defaultFixValues,
		resetOptions: { keepDirtyValues: true },
	});
	const values = useWatch({ control: form.control }) as FixValues;

	const withChoices = (r: CostRequest) =>
		canReview && r.status === "open" ? { ...r, resolutions: resolutionsFrom(values, r) } : r;
	const reviews = Object.fromEntries(
		requests.map((r) => [r.id, reviewOf(withChoices(r), inventory)]),
	);
	const current =
		requests.find((r) => r.id === selected) ??
		requests.find((r) => r.status === "open") ??
		requests[0] ??
		null;

	const field = (config: FormFieldConfig) => (
		<FormField
			key={config.name}
			field={config}
			register={form.register}
			control={form.control}
			getValues={form.getValues}
			setValue={form.setValue}
			errors={form.formState.errors}
			hideRequiredMark
		/>
	);

	const approve = async (saveAsType: boolean) => {
		if (!current || !canReview || pending) return;
		const keys = current.parts.flatMap((p) =>
			["cost", "supplier", "lead", "category", "unit"].map((f) =>
				fixKey(current.id, p.id, f),
			),
		);
		if (!(await form.trigger(keys))) return;
		startTransition(async () => {
			const result = await approveCostRequestAction(current.id, {
				resolutions: resolutionsFrom(form.getValues(), current),
				saveAsType,
			});
			if (!result.ok) {
				toast.error(result.message);
				return;
			}
			const added = result.data.addedSkus;
			toast.success(
				`${current.title} approved at ${naira(result.data.cost)} cost.${added.length ? ` Added ${added.join(", ")} to inventory.` : ""}${saveAsType ? " Create its furniture type next so it can be quoted from the catalogue." : ""}`,
			);
		});
	};

	const ask = (text: string) =>
		new Promise<boolean>((resolve) => {
			if (!current || pending) return resolve(false);
			startTransition(async () => {
				const result = await postCostRequestMessageAction(current.id, text);
				if (!result.ok) {
					toast.error(result.message);
					return resolve(false);
				}
				toast.success(
					canReview
						? `Question sent to ${firstName(current.requestedBy)}.`
						: "Reply sent to procurement.",
				);
				resolve(true);
			});
		});

	const decline = (reason: DeclineReason, alternative: string) =>
		new Promise<boolean>((resolve) => {
			if (!current || !canReview || pending) return resolve(false);
			startTransition(async () => {
				const result = await declineCostRequestAction(current.id, { reason, alternative });
				if (!result.ok) {
					toast.error(result.message);
					return resolve(false);
				}
				toast.success(`${current.title} marked can't source.`);
				resolve(true);
			});
		});

	const reopen = () => {
		if (!current || !canReview || pending) return;
		startTransition(async () => {
			const result = await reopenCostRequestAction(current.id);
			if (!result.ok) {
				toast.error(result.message);
				return;
			}
			toast.success(`${current.title} reopened.`);
		});
	};

	const addImages = (images: { src: string; alt: string }[]) =>
		new Promise<boolean>((resolve) => {
			if (!current) return resolve(false);
			startTransition(async () => {
				const result = await addCostRequestImagesAction(current.id, images);
				if (!result.ok) {
					toast.error(result.message);
					return resolve(false);
				}
				toast.success(
					`Added ${images.length} reference ${images.length === 1 ? "photo" : "photos"}.`,
				);
				resolve(true);
			});
		});

	return (
		<>
			<PageTitle
				pageTitle={costRequestsTitle.pageTitle}
				pageDescription={
					canReview
						? costRequestsTitle.pageDescription
						: "Your custom design requests sent to procurement for pricing. Reply to any questions or add close-up photos here."
				}
			/>
			{requests.length === 0 ? (
				<Card>
					<TableState
						kind="empty"
						title="No cost requests yet"
						description={
							canReview
								? "They arrive here when sales quotes a custom design the parts agent can't fully match."
								: "Custom designs you send to procurement from the quote builder will appear here."
						}
					/>
				</Card>
			) : (
				<div className="flex flex-wrap items-start gap-6">
					<RequestList
						requests={requests}
						reviews={reviews}
						selected={current?.id ?? null}
						filter={filter}
						now={now}
						onFilter={setFilter}
						onSelect={(id) => {
							setSelected(id);
							setFocus(null);
						}}
					/>
					{current ? (
						<RequestDetail
							key={current.id}
							request={current}
							review={reviews[current.id]}
							catalog={catalog}
							now={now}
							canReview={canReview}
							focus={focus}
							pending={pending}
							onFocus={setFocus}
							field={field}
							onApprove={approve}
							onAsk={ask}
							onDecline={decline}
							onReopen={reopen}
							onAddImages={addImages}
						/>
					) : (
						<Card className="flex-[999_1_640px]">
							<TableState
								kind="empty"
								title="Pick a request"
								description="Choose a cost request from the list on the left to review it."
							/>
						</Card>
					)}
				</div>
			)}
		</>
	);
}
