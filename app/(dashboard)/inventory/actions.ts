"use server";

import { lagosToday } from "@/lib/lagosTime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { costLabel, PART_CATEGORIES } from "@/lib/inventory";
import { notifyUser } from "@/lib/notifications";
import { isValidStorageUrl } from "@/lib/storage";
import { removeStorageUrls } from "@/lib/storageServer";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const NO_ACCESS = "You don't have permission to change inventory.";
const MAX_MONEY = 1_000_000_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

const partSchema = z.object({
	mode: z.enum(["create", "edit"]).optional(),
	sku: z
		.string()
		.trim()
		.transform((s) => s.toUpperCase())
		.refine(
			(s) => /^[A-Z0-9-]{3,20}$/.test(s),
			"SKU must be 3–20 letters, numbers, or dashes.",
		),
	name: z.string().trim().min(2, "Part name is required").max(120, "Part name is too long"),
	category: z.enum(PART_CATEGORIES),
	unit: z.string().trim().min(1, "Unit is required").max(40),
	spec: z.string().trim().max(240).default(""),
	unitCost: z.number().nonnegative("Unit cost cannot be negative").max(MAX_MONEY),
	inStock: z.number().nonnegative("Stock cannot be negative").max(1_000_000),
	/** Edits: the stock count the form started from. Stock is only written when it changed. */
	inStockWas: z.number().nonnegative().optional(),
	reorderLevel: z.number().nonnegative("Reorder level cannot be negative").max(1_000_000),
	supplierId: z.string().trim().default(""),
	notes: z.string().trim().max(1000).default(""),
	photoUrl: z
		.string()
		.trim()
		.optional()
		.refine((u) => !u || isValidStorageUrl(u, "parts"), "Invalid part photo URL."),
});

const importRowSchema = z.object({
	sku: z
		.string()
		.trim()
		.transform((s) => s.toUpperCase())
		.refine(
			(s) => /^[A-Z0-9-]{3,20}$/.test(s),
			"Each SKU must be 3–20 letters, numbers, or dashes.",
		),
	name: z.string().trim().max(120).optional(),
	category: z.enum(PART_CATEGORIES).optional(),
	unit: z.string().trim().max(40).optional(),
	spec: z.string().trim().max(240).optional(),
	unitCost: z.number().positive("Unit cost must be above ₦0").max(MAX_MONEY),
	inStock: z.number().nonnegative().max(1_000_000).optional(),
	reorderLevel: z.number().nonnegative().max(1_000_000).optional(),
	supplierId: z.string().trim().optional(),
	notes: z.string().trim().max(1000).optional(),
});

const importSchema = z.object({
	defaultSupplierId: z.string().trim().default(""),
	rows: z.array(importRowSchema).min(1, "Add at least one row to import.").max(500),
});

export type PriceListImportInput = z.input<typeof importSchema>;

function revalidateInventory() {
	revalidatePath("/inventory");
	revalidatePath("/suppliers", "layout");
	revalidatePath("/purchase-orders", "layout");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
	revalidatePath("/work-orders", "layout");
	revalidatePath("/cost-requests");
	revalidatePath("/pricing");
	revalidatePath("/");
}

async function notifyAccounting(
	title: string,
	body: string,
	entityId: string,
	excludeUserId: string,
) {
	if (!hasAdminClient()) return;
	const admin = createAdminClient();
	const { data: roles } = await admin
		.from("user_roles")
		.select("user_id")
		.eq("role", "accounting");
	const ids = [...new Set((roles ?? []).map((r) => r.user_id as string))].filter(
		(uid) => uid !== excludeUserId,
	);
	await Promise.all(
		ids.map((userId) =>
			notifyUser({
				userId,
				eventId: "part_cost_changed",
				title,
				body,
				href: "/inventory",
				entityType: "part",
				entityId,
			}),
		),
	);
}

/** Adds a part, or updates it when the SKU exists. Cost changes are stamped, logged, and sent to Accounting. */
export async function savePartAction(
	raw: z.input<typeof partSchema>,
): Promise<ActionResult<{ created: boolean; costChanged: boolean }>> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);
	const parsed = partSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid part.");
	const p = parsed.data;

	const unitCost = round2(p.unitCost);
	const inStock = round2(p.inStock);
	const reorderLevel = round2(p.reorderLevel);

	const supabase = await createClient();
	const { data: before, error: readError } = await supabase
		.from("parts")
		.select("name, unit_cost, in_stock, reserved, is_archived, photo_url")
		.eq("sku", p.sku)
		.maybeSingle();
	if (readError) return fail(readError.message);

	// An edit that left the stock count alone doesn't write it, so stock received or
	// picked while the form was open isn't put back to the old number.
	const inStockWas = p.inStockWas === undefined ? undefined : round2(p.inStockWas);
	const stockEdited = !before || inStockWas === undefined || inStockWas !== inStock;

	if (p.mode === "create" && before) {
		return fail(
			before.is_archived
				? `${p.sku} belongs to an archived part (${before.name}). Restore it or choose another SKU.`
				: `${p.sku} is already used by another part.`,
		);
	}
	if (p.mode === "edit" && !before) {
		return fail(`Part ${p.sku} could not be found.`);
	}

	if (before && stockEdited && inStock < Number(before.reserved)) {
		return fail(
			`In stock (${inStock}) cannot be less than the ${Number(before.reserved)} reserved for confirmed job cards.`,
		);
	}

	if (p.supplierId) {
		const { data: sup, error: supError } = await supabase
			.from("suppliers")
			.select("id")
			.eq("id", p.supplierId)
			.eq("is_active", true)
			.maybeSingle();
		if (supError) return fail(supError.message);
		if (!sup) return fail("The selected supplier could not be found or is inactive.");
	}

	const oldCost = before ? Number(before.unit_cost) : null;
	const costChanged = !before || oldCost !== unitCost;
	const nextPhotoUrl =
		p.photoUrl !== undefined ? p.photoUrl || null : (before?.photo_url ?? null);
	const todayIso = lagosToday();

	const columns = {
		name: p.name,
		category: p.category,
		unit: p.unit,
		spec: p.spec,
		unit_cost: unitCost,
		...(stockEdited && { in_stock: inStock }),
		reorder_level: reorderLevel,
		supplier_id: p.supplierId || null,
		notes: p.notes,
		photo_url: nextPhotoUrl,
		...(costChanged && {
			cost_updated_on: todayIso,
			cost_updated_by: actor.name,
		}),
	};

	let error;
	if (!before) {
		({ error } = await supabase
			.from("parts")
			.insert({ sku: p.sku, in_stock: inStock, ...columns }));
	} else {
		let update = supabase.from("parts").update(columns).eq("sku", p.sku);
		// A changed count is only written over the number the form started from
		if (stockEdited && inStockWas !== undefined) update = update.eq("in_stock", inStockWas);
		const { data: updatedRows, error: updateError } = await update.select("sku");
		error = updateError;
		if (!error && !updatedRows?.length) {
			return fail(
				`Stock for ${p.name} changed while you were editing (now ${Number(before.in_stock)}). Close the form and enter the count again.`,
			);
		}
	}
	if (error) {
		return fail(
			error.code === "23505" ? `${p.sku} is already used by another part.` : error.message,
		);
	}

	// The part's main supplier sells it and is marked preferred on supplier_materials,
	// keeping Inventory and Suppliers atomically in sync (keeps existing supplier price/ratings).
	if (p.supplierId) {
		const { error: linkError } = await supabase
			.from("supplier_materials")
			.upsert(
				{ supplier_id: p.supplierId, sku: p.sku, price: unitCost },
				{ onConflict: "supplier_id,sku", ignoreDuplicates: true },
			);
		if (linkError)
			return fail(`Part saved, but linking it to the supplier failed: ${linkError.message}`);
		const { error: prefError } = await supabase.rpc("set_preferred_supplier", {
			p_sku: p.sku,
			p_supplier_id: p.supplierId,
		});
		if (prefError)
			return fail(`Part saved, but setting preferred supplier failed: ${prefError.message}`);
	}

	if (before?.photo_url && before.photo_url !== nextPhotoUrl) {
		await removeStorageUrls(supabase, [before.photo_url as string], "parts");
	}

	const actorLabel = `${actor.name} (${actor.role})`;

	if (!before) {
		await Promise.all([
			supabase.from("audit_logs").insert({
				actor_id: actor.id,
				action: "part.created",
				entity_type: "part",
				entity_id: p.sku,
				new_values: {
					name: p.name,
					category: p.category,
					unit_cost: unitCost,
					in_stock: inStock,
					supplier_id: p.supplierId || null,
				},
			}),
			unitCost > 0
				? supabase.from("pricing_history").insert({
						summary: `${p.name} (${p.sku}) added at ${costLabel(unitCost)}/${p.unit}`,
						actor_id: actor.id,
						actor_label: actorLabel,
					})
				: null,
			unitCost > 0
				? notifyAccounting(
						`New material added: ${p.name}`,
						`${actor.name} added ${p.name} (${p.sku}) at ${costLabel(unitCost)} per ${p.unit}.`,
						p.sku,
						actor.id,
					)
				: null,
		]);
	} else if (costChanged && oldCost !== null) {
		const summary = `${p.name} (${p.sku}) unit cost ${costLabel(oldCost)} → ${costLabel(unitCost)}`;
		await Promise.all([
			supabase.from("audit_logs").insert({
				actor_id: actor.id,
				action: "part.cost_changed",
				entity_type: "part",
				entity_id: p.sku,
				old_values: { unit_cost: oldCost },
				new_values: { unit_cost: unitCost },
			}),
			supabase.from("pricing_history").insert({
				summary,
				actor_id: actor.id,
				actor_label: actorLabel,
			}),
			notifyAccounting(
				`Part cost updated: ${p.name}`,
				`${actor.name} changed ${p.name} (${p.sku}) from ${costLabel(oldCost)} to ${costLabel(unitCost)} per ${p.unit}.`,
				p.sku,
				actor.id,
			),
		]);
	}

	revalidateInventory();
	return { ok: true, data: { created: !before, costChanged: Boolean(before) && costChanged } };
}

/** Imports a supplier price list CSV: updates matching SKUs' unit costs and creates valid new parts. */
export async function importPriceListAction(
	raw: PriceListImportInput,
): Promise<
	ActionResult<{ updated: number; created: number; costChanges: number; skipped: number }>
> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);

	const parsed = importSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid price list.");

	const supabase = await createClient();
	const supplierIds = [
		...new Set(
			[
				parsed.data.defaultSupplierId,
				...parsed.data.rows.map((r) => r.supplierId ?? ""),
			].filter(Boolean),
		),
	];

	const [{ data: existingParts, error: partsError }, { data: activeSuppliers, error: supError }] =
		await Promise.all([
			supabase
				.from("parts")
				.select("sku, name, unit, unit_cost, reserved, is_archived, supplier_id")
				.in(
					"sku",
					parsed.data.rows.map((r) => r.sku),
				),
			supplierIds.length > 0
				? supabase
						.from("suppliers")
						.select("id")
						.in("id", supplierIds)
						.eq("is_active", true)
				: Promise.resolve({ data: [], error: null }),
		]);

	if (partsError) return fail(partsError.message);
	if (supError) return fail(supError.message);

	const validSuppliers = new Set((activeSuppliers ?? []).map((s) => s.id as string));
	if (parsed.data.defaultSupplierId && !validSuppliers.has(parsed.data.defaultSupplierId)) {
		return fail("The selected default supplier is not active.");
	}

	const bySku = new Map((existingParts ?? []).map((row) => [row.sku as string, row]));
	const todayIso = lagosToday();
	const actorLabel = `${actor.name} (${actor.role})`;

	let updated = 0;
	let created = 0;
	let costChanges = 0;
	let skipped = 0;
	const changedSummaries: string[] = [];

	// Deduplicate by SKU (last row in CSV wins)
	const deduped = [...new Map(parsed.data.rows.map((r) => [r.sku, r])).values()];

	for (const row of deduped) {
		const unitCost = round2(row.unitCost);
		const rowSupplierId =
			row.supplierId && validSuppliers.has(row.supplierId)
				? row.supplierId
				: parsed.data.defaultSupplierId || "";
		const existing = bySku.get(row.sku);

		if (existing) {
			if (existing.is_archived) {
				skipped++;
				continue;
			}
			const oldCost = Number(existing.unit_cost);
			const costChanged = oldCost !== unitCost;
			const nextInStock =
				row.inStock !== undefined && round2(row.inStock) >= Number(existing.reserved)
					? round2(row.inStock)
					: undefined;

			const { error: upError } = await supabase
				.from("parts")
				.update({
					...(row.name ? { name: row.name } : {}),
					...(row.spec !== undefined ? { spec: row.spec } : {}),
					...(row.reorderLevel !== undefined
						? { reorder_level: round2(row.reorderLevel) }
						: {}),
					...(nextInStock !== undefined ? { in_stock: nextInStock } : {}),
					...(row.notes !== undefined ? { notes: row.notes } : {}),
					...(rowSupplierId ? { supplier_id: rowSupplierId } : {}),
					unit_cost: unitCost,
					...(costChanged
						? { cost_updated_on: todayIso, cost_updated_by: actor.name }
						: {}),
				})
				.eq("sku", row.sku);

			if (upError) return fail(`Failed on ${row.sku}: ${upError.message}`);
			updated++;

			const effectiveSupplier = rowSupplierId || (existing.supplier_id as string | null);
			if (effectiveSupplier) {
				await supabase
					.from("supplier_materials")
					.upsert(
						{ supplier_id: effectiveSupplier, sku: row.sku, price: unitCost },
						{ onConflict: "supplier_id,sku" },
					);
			}

			if (costChanged) {
				costChanges++;
				const label = `${row.name || existing.name} (${row.sku}) unit cost ${costLabel(oldCost)} → ${costLabel(unitCost)}`;
				changedSummaries.push(label);
				await supabase.from("audit_logs").insert({
					actor_id: actor.id,
					action: "part.cost_changed",
					entity_type: "part",
					entity_id: row.sku,
					old_values: { unit_cost: oldCost },
					new_values: { unit_cost: unitCost, source: "price_list_import" },
				});
			}
		} else {
			if (!row.name || !row.category || !row.unit) {
				skipped++;
				continue;
			}
			const { error: insError } = await supabase.from("parts").insert({
				sku: row.sku,
				name: row.name,
				category: row.category,
				unit: row.unit,
				spec: row.spec ?? "",
				unit_cost: unitCost,
				cost_updated_on: todayIso,
				cost_updated_by: actor.name,
				in_stock: round2(row.inStock ?? 0),
				reorder_level: round2(row.reorderLevel ?? 0),
				supplier_id: rowSupplierId || null,
				notes: row.notes ?? "",
			});
			if (insError) return fail(`Failed on ${row.sku}: ${insError.message}`);
			created++;
			costChanges++;
			changedSummaries.push(
				`${row.name} (${row.sku}) added at ${costLabel(unitCost)}/${row.unit}`,
			);

			if (rowSupplierId) {
				await supabase
					.from("supplier_materials")
					.upsert(
						{ supplier_id: rowSupplierId, sku: row.sku, price: unitCost },
						{ onConflict: "supplier_id,sku" },
					);
			}
			await supabase.from("audit_logs").insert({
				actor_id: actor.id,
				action: "part.created",
				entity_type: "part",
				entity_id: row.sku,
				new_values: {
					name: row.name,
					category: row.category,
					unit_cost: unitCost,
					source: "price_list_import",
				},
			});
		}
	}

	if (costChanges > 0) {
		const summary =
			changedSummaries.length === 1
				? changedSummaries[0]
				: `Price list imported: ${updated} updated, ${created} added (${costChanges} cost ${costChanges === 1 ? "change" : "changes"})`;
		await Promise.all([
			supabase.from("pricing_history").insert({
				summary,
				actor_id: actor.id,
				actor_label: actorLabel,
			}),
			notifyAccounting(
				`Supplier price list imported (${costChanges} cost ${costChanges === 1 ? "change" : "changes"})`,
				`${actor.name} imported a price list: ${updated} updated, ${created} added.`,
				"price-list-import",
				actor.id,
			),
		]);
	}

	revalidateInventory();
	return { ok: true, data: { updated, created, costChanges, skipped } };
}

/** Archives a part (hidden from quotes and furniture types), or restores it. */
export async function setPartArchivedAction(sku: string, archived: boolean): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);
	if (
		typeof sku !== "string" ||
		!sku.trim() ||
		sku.length > 100 ||
		typeof archived !== "boolean"
	) {
		return fail("Invalid part.");
	}

	const supabase = await createClient();
	let update = supabase.from("parts").update({ is_archived: archived }).eq("sku", sku);
	// Stock held for open job cards must be picked or released first. Checked in
	// the update itself, so a reservation made meanwhile still stops it.
	if (archived) update = update.eq("reserved", 0);
	const { data, error } = await update.select("sku, name");
	if (error) return fail(error.message);
	if (!data?.length) {
		const { data: part } = await supabase
			.from("parts")
			.select("reserved")
			.eq("sku", sku)
			.maybeSingle();
		if (archived && part && Number(part.reserved) > 0) {
			return fail(
				`${Number(part.reserved)} of this part are held for open job cards. Archive it once they're picked or released.`,
			);
		}
		return fail("Part not found.");
	}

	const { error: auditError } = await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: archived ? "part.archived" : "part.restored",
		entity_type: "part",
		entity_id: sku,
		new_values: { name: data[0].name, is_archived: archived },
	});
	if (auditError) {
		console.error("Failed to log part archive state:", auditError.message);
	}

	revalidateInventory();
	return { ok: true };
}
