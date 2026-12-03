"use server";

import { exactIMatch } from "@/lib/likePattern";
import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";
import { CACHE_TAGS } from "@/lib/cacheTags";
import type { CostItem } from "@/lib/costRates";
import { requirePermission } from "@/lib/session";
import { createClient } from "@/utils/supabase/server";

export type ActionResult<T = undefined> =
	(T extends undefined ? { ok: true } : { ok: true; data: T }) | { ok: false; message: string };

const MAX_MONEY = 1_000_000_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

const overheadsSchema = z.object({
	rent: z.number().min(0, "Rent cannot be negative").max(MAX_MONEY, "Rent amount looks too high"),
	power: z
		.number()
		.min(0, "Power & diesel cannot be negative")
		.max(MAX_MONEY, "Power & diesel amount looks too high"),
	other: z
		.number()
		.min(0, "Other costs cannot be negative")
		.max(MAX_MONEY, "Other costs amount looks too high"),
	hoursEach: z
		.number()
		.positive("Hours per month must be above 0")
		.max(744, "Hours per month cannot exceed 744"),
});

const costItemSchema = z.object({
	id: z.string().uuid("Invalid cost item ID").optional(),
	name: z.string().trim().min(1, "Cost item name is required").max(120, "Name is too long"),
	note: z.string().trim().max(500, "Notes must be under 500 characters").default(""),
	type: z.enum(["Direct", "Indirect"]),
	per: z.string().trim().min(1, "Select how this item is charged").max(40),
	amount: z.number().min(0, "Amount cannot be negative").max(MAX_MONEY, "Amount looks too high"),
});

const contingencySchema = z.object({
	percent: z
		.number()
		.min(0, "Contingency cannot be negative")
		.max(100, "Contingency must be between 0% and 100%"),
});

function toCostItem(row: {
	id: string;
	name: string;
	note: string | null;
	cost_type: string;
	charged_per: string;
	amount: number | string;
}): CostItem {
	return {
		id: row.id,
		name: row.name,
		note: row.note ?? "",
		type: row.cost_type as CostItem["type"],
		per: row.charged_per,
		amount: Number(row.amount),
	};
}

async function writeCostAudit(
	supabase: Awaited<ReturnType<typeof createClient>>,
	params: {
		actorId: string;
		action: string;
		entityType: "overhead_settings" | "cost_item";
		entityId: string;
		oldValues?: Record<string, unknown> | null;
		newValues?: Record<string, unknown> | null;
	},
) {
	const { error } = await supabase.from("audit_logs").insert({
		actor_id: params.actorId,
		action: params.action,
		entity_type: params.entityType,
		entity_id: params.entityId,
		old_values: params.oldValues ?? null,
		new_values: params.newValues ?? null,
	});
	if (error) {
		console.error(`Failed to write cost-rates audit log (${params.action}):`, error.message);
	}
}

export async function saveOverheadsAction(
	rawInput: z.input<typeof overheadsSchema>,
): Promise<ActionResult> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = overheadsSchema.safeParse(rawInput);
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? "Invalid overhead inputs.",
		};
	}

	const supabase = await createClient();
	const { data: before } = await supabase
		.from("overhead_settings")
		.select("rent_monthly, power_monthly, other_monthly, hours_per_production_person")
		.eq("id", 1)
		.maybeSingle();

	const payload = {
		id: 1,
		rent_monthly: round2(parsed.data.rent),
		power_monthly: round2(parsed.data.power),
		other_monthly: round2(parsed.data.other),
		hours_per_production_person: round2(parsed.data.hoursEach),
		updated_by: actor.id,
	};

	const { error } = await supabase
		.from("overhead_settings")
		.upsert(payload, { onConflict: "id" });

	if (error) {
		return { ok: false, message: error.message };
	}

	await writeCostAudit(supabase, {
		actorId: actor.id,
		action: "overhead.updated",
		entityType: "overhead_settings",
		entityId: "1",
		oldValues: before
			? {
					rent_monthly: Number(before.rent_monthly),
					power_monthly: Number(before.power_monthly),
					other_monthly: Number(before.other_monthly),
					hours_per_production_person: Number(before.hours_per_production_person),
				}
			: null,
		newValues: {
			rent_monthly: payload.rent_monthly,
			power_monthly: payload.power_monthly,
			other_monthly: payload.other_monthly,
			hours_per_production_person: payload.hours_per_production_person,
		},
	});

	updateTag(CACHE_TAGS.overheadSettings);
	revalidatePath("/cost-rates");
	revalidatePath("/cost-rates/other");
	revalidatePath("/staff");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
	return { ok: true };
}

export async function saveCostItemAction(
	rawInput: z.input<typeof costItemSchema>,
): Promise<ActionResult<CostItem>> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = costItemSchema.safeParse(rawInput);
	if (!parsed.success) {
		return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid cost item." };
	}

	const input = parsed.data;
	const supabase = await createClient();
	const payload = {
		name: input.name,
		note: input.note,
		cost_type: input.type,
		charged_per: input.per,
		amount: round2(input.amount),
	};

	let duplicateQuery = supabase
		.from("cost_items")
		.select("id")
		.eq("is_active", true)
		.filter("name", "imatch", exactIMatch(input.name));
	if (input.id) {
		duplicateQuery = duplicateQuery.neq("id", input.id);
	}
	const { data: duplicate } = await duplicateQuery.limit(1).maybeSingle();
	if (duplicate) {
		return { ok: false, message: `A standard cost item named "${input.name}" already exists.` };
	}

	if (input.id) {
		const { data: before, error: readError } = await supabase
			.from("cost_items")
			.select("id, name, note, cost_type, charged_per, amount")
			.eq("id", input.id)
			.eq("is_active", true)
			.maybeSingle();

		if (readError) {
			return { ok: false, message: readError.message };
		}
		if (!before) {
			return { ok: false, message: "Cost item not found or already removed." };
		}

		const { data, error } = await supabase
			.from("cost_items")
			.update(payload)
			.eq("id", input.id)
			.eq("is_active", true)
			.select("id, name, note, cost_type, charged_per, amount")
			.single();

		if (error || !data) {
			return {
				ok: false,
				message:
					error?.code === "23505"
						? `A standard cost item named "${input.name}" already exists.`
						: (error?.message ?? "Could not update cost item."),
			};
		}

		await writeCostAudit(supabase, {
			actorId: actor.id,
			action: "cost_item.updated",
			entityType: "cost_item",
			entityId: data.id,
			oldValues: {
				name: before.name,
				note: before.note,
				cost_type: before.cost_type,
				charged_per: before.charged_per,
				amount: Number(before.amount),
			},
			newValues: payload,
		});

		updateTag(CACHE_TAGS.costItems);
		revalidatePath("/cost-rates/other");
		revalidatePath("/furniture-types", "layout");
		revalidatePath("/quotes/new", "layout");
		return { ok: true, data: toCostItem(data) };
	}

	const { data, error } = await supabase
		.from("cost_items")
		.insert(payload)
		.select("id, name, note, cost_type, charged_per, amount")
		.single();

	if (error || !data) {
		return {
			ok: false,
			message:
				error?.code === "23505"
					? `A standard cost item named "${input.name}" already exists.`
					: (error?.message ?? "Could not add cost item."),
		};
	}

	await writeCostAudit(supabase, {
		actorId: actor.id,
		action: "cost_item.created",
		entityType: "cost_item",
		entityId: data.id,
		newValues: payload,
	});

	updateTag(CACHE_TAGS.costItems);
	revalidatePath("/cost-rates/other");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
	return { ok: true, data: toCostItem(data) };
}

export async function removeCostItemAction(id: string): Promise<ActionResult> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = z.string().uuid("Invalid cost item ID").safeParse(id);
	if (!parsed.success) {
		return { ok: false, message: "Invalid cost item ID." };
	}

	const supabase = await createClient();
	const { data: before, error: readError } = await supabase
		.from("cost_items")
		.select("id, name, cost_type, charged_per, amount")
		.eq("id", parsed.data)
		.eq("is_active", true)
		.maybeSingle();

	if (readError) {
		return { ok: false, message: readError.message };
	}
	if (!before) {
		return { ok: false, message: "Cost item not found or already removed." };
	}

	const { data: updated, error } = await supabase
		.from("cost_items")
		.update({ is_active: false })
		.eq("id", parsed.data)
		.eq("is_active", true)
		.select("id");

	if (error) {
		return { ok: false, message: error.message };
	}
	if (!updated?.length) {
		return { ok: false, message: "Cost item not found or already removed." };
	}

	await writeCostAudit(supabase, {
		actorId: actor.id,
		action: "cost_item.removed",
		entityType: "cost_item",
		entityId: parsed.data,
		oldValues: {
			name: before.name,
			cost_type: before.cost_type,
			charged_per: before.charged_per,
			amount: Number(before.amount),
			is_active: true,
		},
		newValues: { is_active: false },
	});

	updateTag(CACHE_TAGS.costItems);
	revalidatePath("/cost-rates/other");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
	return { ok: true };
}

export async function saveContingencyAction(
	rawInput: z.input<typeof contingencySchema>,
): Promise<ActionResult> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = contingencySchema.safeParse(rawInput);
	if (!parsed.success) {
		return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid contingency." };
	}

	const percent = round2(parsed.data.percent);
	const supabase = await createClient();
	const { data: before } = await supabase
		.from("overhead_settings")
		.select("contingency_percent")
		.eq("id", 1)
		.maybeSingle();

	const { error } = await supabase.from("overhead_settings").upsert(
		{
			id: 1,
			contingency_percent: percent,
			updated_by: actor.id,
		},
		{ onConflict: "id" },
	);

	if (error) {
		return { ok: false, message: error.message };
	}

	await writeCostAudit(supabase, {
		actorId: actor.id,
		action: "contingency.updated",
		entityType: "overhead_settings",
		entityId: "1",
		oldValues: before ? { contingency_percent: Number(before.contingency_percent) } : null,
		newValues: { contingency_percent: percent },
	});

	updateTag(CACHE_TAGS.overheadSettings);
	revalidatePath("/cost-rates/other");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
	return { ok: true };
}
