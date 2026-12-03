"use server";

import { exactIMatch } from "@/lib/likePattern";
import dayjs from "dayjs";
import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";
import { CACHE_TAGS } from "@/lib/cacheTags";
import { categoryIdFor } from "@/lib/furnitureTypes";
import type { MarkupCategory, PricingChange } from "@/lib/pricing";
import { requirePermission } from "@/lib/session";
import { createClient } from "@/utils/supabase/server";

export type ActionResult<T = undefined> =
	(T extends undefined ? { ok: true } : { ok: true; data: T }) | { ok: false; message: string };

const MAX_PERCENT = 999.99;
const MAX_MONEY = 1_000_000_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

const updateMarkupsSchema = z.array(
	z.object({
		id: z.string().min(1),
		markup: z
			.number()
			.min(0, "Markup cannot be negative")
			.max(MAX_PERCENT, "Markup cannot exceed 999.99%"),
	}),
);

const categorySchema = z
	.object({
		id: z.string().min(1).optional(),
		name: z.string().trim().min(1, "Category name is required").max(80, "Name is too long"),
		markup: z
			.number()
			.min(0, "Markup cannot be negative")
			.max(MAX_PERCENT, "Markup cannot exceed 999.99%"),
		ceiling: z
			.number()
			.min(0, "Ceiling cannot be negative")
			.max(MAX_PERCENT, "Ceiling cannot exceed 999.99%"),
		exampleCost: z
			.number()
			.min(0, "Example cost cannot be negative")
			.max(MAX_MONEY, "Example cost looks too high")
			.default(0),
	})
	.refine((v) => v.markup <= v.ceiling, {
		message: "Markup cannot be higher than the category ceiling.",
	});

function revalidatePricingConsumers() {
	updateTag(CACHE_TAGS.markupCategories);
	revalidatePath("/pricing");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
}

function toMarkupCategory(row: {
	id: string;
	name: string;
	furniture_types_count: number | string;
	markup_percent: number | string;
	ceiling_percent: number | string;
	example_cost: number | string;
}): MarkupCategory {
	return {
		id: row.id,
		name: row.name,
		types: Number(row.furniture_types_count),
		markup: Number(row.markup_percent),
		ceiling: Number(row.ceiling_percent),
		exampleCost: Number(row.example_cost),
	};
}

export async function saveCategoryMarkupsAction(
	rawChanges: z.input<typeof updateMarkupsSchema>,
): Promise<ActionResult<{ entries: PricingChange[] }>> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = updateMarkupsSchema.safeParse(rawChanges);
	if (!parsed.success || parsed.data.length === 0) {
		return {
			ok: false,
			message: parsed.success
				? "No valid markup changes to save."
				: (parsed.error.issues[0]?.message ?? "No valid markup changes to save."),
		};
	}

	const supabase = await createClient();
	const ids = parsed.data.map((c) => c.id);

	const { data: existingRows, error: fetchError } = await supabase
		.from("markup_categories")
		.select("id, name, markup_percent, ceiling_percent")
		.in("id", ids);

	if (fetchError || !existingRows) {
		return { ok: false, message: fetchError?.message ?? "Could not load markup categories." };
	}

	const byId = new Map(existingRows.map((r) => [r.id, r]));

	for (const change of parsed.data) {
		const current = byId.get(change.id);
		if (!current) {
			return { ok: false, message: `Unknown category: ${change.id}` };
		}
		const nextMarkup = round2(change.markup);
		if (nextMarkup > Number(current.ceiling_percent)) {
			return {
				ok: false,
				message: `${current.name} markup (${nextMarkup}%) exceeds the ${current.ceiling_percent}% ceiling.`,
			};
		}
	}

	const actorLabel = `${actor.name} (${actor.role})`;
	const entries: PricingChange[] = [];

	for (const change of parsed.data) {
		const current = byId.get(change.id)!;
		const oldMarkup = Number(current.markup_percent);
		const nextMarkup = round2(change.markup);
		if (oldMarkup === nextMarkup) continue;

		const { error: updateError } = await supabase
			.from("markup_categories")
			.update({ markup_percent: nextMarkup })
			.eq("id", change.id);

		if (updateError) {
			return { ok: false, message: updateError.message };
		}

		const summary = `${current.name} markup ${oldMarkup}% → ${nextMarkup}%`;
		const [{ data: historyRow, error: historyError }, { error: auditError }] =
			await Promise.all([
				supabase
					.from("pricing_history")
					.insert({
						summary,
						actor_id: actor.id,
						actor_label: actorLabel,
					})
					.select("created_at")
					.single(),
				supabase.from("audit_logs").insert({
					actor_id: actor.id,
					action: "pricing.markup_changed",
					entity_type: "markup_category",
					entity_id: change.id,
					old_values: { markup_percent: oldMarkup },
					new_values: { markup_percent: nextMarkup },
				}),
			]);
		if (historyError) {
			console.error("Failed to write pricing history:", historyError.message);
		}
		if (auditError) {
			console.error("Failed to write pricing audit log:", auditError.message);
		}

		entries.unshift({
			what: summary,
			who: `${actorLabel} · ${dayjs(historyRow?.created_at ?? undefined).format("D MMM YYYY, HH:mm")}`,
		});
	}

	revalidatePricingConsumers();
	return { ok: true, data: { entries } };
}

export async function saveMarkupCategoryAction(
	rawInput: z.input<typeof categorySchema>,
): Promise<ActionResult<{ category: MarkupCategory; historyEntry: PricingChange | null }>> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = categorySchema.safeParse(rawInput);
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? "Please check the category fields.",
		};
	}

	const input = parsed.data;
	const markup = round2(input.markup);
	const ceiling = round2(input.ceiling);
	const exampleCost = round2(input.exampleCost);
	const actorLabel = `${actor.name} (${actor.role})`;
	const supabase = await createClient();

	// Case-insensitive duplicate name check
	let duplicateQuery = supabase
		.from("markup_categories")
		.select("id")
		.filter("name", "imatch", exactIMatch(input.name));
	if (input.id) {
		duplicateQuery = duplicateQuery.neq("id", input.id);
	}
	const { data: duplicate } = await duplicateQuery.limit(1).maybeSingle();
	if (duplicate) {
		return { ok: false, message: `A category named "${input.name}" already exists.` };
	}

	if (input.id) {
		const { data: before, error: readError } = await supabase
			.from("markup_categories")
			.select(
				"id, name, furniture_types_count, markup_percent, ceiling_percent, example_cost",
			)
			.eq("id", input.id)
			.maybeSingle();

		if (readError) return { ok: false, message: readError.message };
		if (!before) return { ok: false, message: "Category not found." };

		const { data, error } = await supabase
			.from("markup_categories")
			.update({
				name: input.name,
				markup_percent: markup,
				ceiling_percent: ceiling,
				example_cost: exampleCost,
			})
			.eq("id", input.id)
			.select(
				"id, name, furniture_types_count, markup_percent, ceiling_percent, example_cost",
			)
			.single();

		if (error || !data) {
			return {
				ok: false,
				message:
					error?.code === "23505"
						? `A category named "${input.name}" already exists.`
						: (error?.message ?? "Could not update category."),
			};
		}

		const oldMarkup = Number(before.markup_percent);
		const oldCeiling = Number(before.ceiling_percent);
		const parts: string[] = [];
		if (before.name !== input.name) parts.push(`renamed from ${before.name}`);
		if (oldMarkup !== markup) parts.push(`markup ${oldMarkup}% → ${markup}%`);
		if (oldCeiling !== ceiling) parts.push(`ceiling ${oldCeiling}% → ${ceiling}%`);
		const summary =
			parts.length > 0
				? `${input.name}: ${parts.join(", ")}`
				: `${input.name} example cost updated`;

		const [{ data: historyRow, error: historyError }, { error: auditError }] =
			await Promise.all([
				supabase
					.from("pricing_history")
					.insert({
						summary,
						actor_id: actor.id,
						actor_label: actorLabel,
					})
					.select("created_at")
					.single(),
				supabase.from("audit_logs").insert({
					actor_id: actor.id,
					action: "pricing.category_updated",
					entity_type: "markup_category",
					entity_id: data.id,
					old_values: {
						name: before.name,
						markup_percent: oldMarkup,
						ceiling_percent: oldCeiling,
						example_cost: Number(before.example_cost),
					},
					new_values: {
						name: input.name,
						markup_percent: markup,
						ceiling_percent: ceiling,
						example_cost: exampleCost,
					},
				}),
			]);
		if (historyError) {
			console.error("Failed to write pricing history:", historyError.message);
		}
		if (auditError) {
			console.error("Failed to write pricing audit log:", auditError.message);
		}

		revalidatePricingConsumers();
		return {
			ok: true,
			data: {
				category: toMarkupCategory(data),
				historyEntry: {
					what: summary,
					who: `${actorLabel} · ${dayjs(historyRow?.created_at ?? undefined).format("D MMM YYYY, HH:mm")}`,
				},
			},
		};
	}

	const id = categoryIdFor(input.name);
	if (!id) {
		return { ok: false, message: "Use letters or numbers in the category name." };
	}

	const { data: last } = await supabase
		.from("markup_categories")
		.select("sort_order")
		.order("sort_order", { ascending: false })
		.limit(1)
		.maybeSingle();

	const { data, error } = await supabase
		.from("markup_categories")
		.insert({
			id,
			name: input.name,
			markup_percent: markup,
			ceiling_percent: ceiling,
			example_cost: exampleCost,
			sort_order: Number(last?.sort_order ?? 0) + 1,
		})
		.select("id, name, furniture_types_count, markup_percent, ceiling_percent, example_cost")
		.single();

	if (error || !data) {
		return {
			ok: false,
			message:
				error?.code === "23505"
					? `A category named "${input.name}" already exists.`
					: (error?.message ?? "Could not add category."),
		};
	}

	const summary = `${input.name} category added: ${markup}% markup, ${ceiling}% ceiling`;
	const [{ data: historyRow, error: historyError }, { error: auditError }] = await Promise.all([
		supabase
			.from("pricing_history")
			.insert({
				summary,
				actor_id: actor.id,
				actor_label: actorLabel,
			})
			.select("created_at")
			.single(),
		supabase.from("audit_logs").insert({
			actor_id: actor.id,
			action: "pricing.category_added",
			entity_type: "markup_category",
			entity_id: data.id,
			new_values: {
				name: input.name,
				markup_percent: markup,
				ceiling_percent: ceiling,
				example_cost: exampleCost,
			},
		}),
	]);
	if (historyError) {
		console.error("Failed to write pricing history:", historyError.message);
	}
	if (auditError) {
		console.error("Failed to write pricing audit log:", auditError.message);
	}

	revalidatePricingConsumers();
	return {
		ok: true,
		data: {
			category: toMarkupCategory(data),
			historyEntry: {
				what: summary,
				who: `${actorLabel} · ${dayjs(historyRow?.created_at ?? undefined).format("D MMM YYYY, HH:mm")}`,
			},
		},
	};
}

export async function removeMarkupCategoryAction(
	id: string,
): Promise<ActionResult<{ historyEntry: PricingChange }>> {
	const actor = await requirePermission("pricing_rules.edit");
	const trimmed = typeof id === "string" ? id.trim().slice(0, 100) : "";
	if (!trimmed) return { ok: false, message: "Invalid category ID." };

	const supabase = await createClient();
	const { data: before, error: readError } = await supabase
		.from("markup_categories")
		.select("id, name, furniture_types_count, markup_percent, ceiling_percent")
		.eq("id", trimmed)
		.maybeSingle();

	if (readError) return { ok: false, message: readError.message };
	if (!before) return { ok: false, message: "Category not found." };

	const typesCount = Number(before.furniture_types_count);
	if (typesCount > 0) {
		return {
			ok: false,
			message: `Move or delete the ${typesCount} furniture ${typesCount === 1 ? "type" : "types"} in ${before.name} before removing this category.`,
		};
	}

	const { data: deleted, error: deleteError } = await supabase
		.from("markup_categories")
		.delete()
		.eq("id", trimmed)
		.select("id");

	if (deleteError) {
		return {
			ok: false,
			message:
				deleteError.code === "23503"
					? `${before.name} is still used by one or more furniture types.`
					: deleteError.message,
		};
	}
	if (!deleted?.length) {
		return { ok: false, message: "Category could not be deleted (it may still be in use)." };
	}

	const actorLabel = `${actor.name} (${actor.role})`;
	const summary = `${before.name} category removed`;

	const [{ data: historyRow, error: historyError }, { error: auditError }] = await Promise.all([
		supabase
			.from("pricing_history")
			.insert({
				summary,
				actor_id: actor.id,
				actor_label: actorLabel,
			})
			.select("created_at")
			.single(),
		supabase.from("audit_logs").insert({
			actor_id: actor.id,
			action: "pricing.category_removed",
			entity_type: "markup_category",
			entity_id: trimmed,
			old_values: {
				name: before.name,
				markup_percent: Number(before.markup_percent),
				ceiling_percent: Number(before.ceiling_percent),
			},
		}),
	]);
	if (historyError) {
		console.error("Failed to write pricing history:", historyError.message);
	}
	if (auditError) {
		console.error("Failed to write pricing audit log:", auditError.message);
	}

	revalidatePricingConsumers();
	return {
		ok: true,
		data: {
			historyEntry: {
				what: summary,
				who: `${actorLabel} · ${dayjs(historyRow?.created_at ?? undefined).format("D MMM YYYY, HH:mm")}`,
			},
		},
	};
}
