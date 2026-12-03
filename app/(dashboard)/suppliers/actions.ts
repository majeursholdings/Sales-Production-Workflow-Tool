"use server";

import { lagosToday } from "@/lib/lagosTime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import {
	DEFAULT_COUNTRY,
	EMPTY_ADDRESS,
	addressLine,
	cleanAddress,
	countryName,
	isCountry,
	type PostalAddress,
} from "@/lib/address";
import { postalAddressSchema } from "@/lib/address/schema";
import { joinName } from "@/lib/names";
import { nameSchemaParts } from "@/lib/nameSchema";
import { notifyUser } from "@/lib/notifications";
import { scoreOf, supplierId as slugFor } from "@/lib/suppliers";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const NO_ACCESS = "You don't have permission to change suppliers.";
const MAX_MONEY = 1_000_000_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

const detailsSchema = z.object({
	business: z.string().trim().min(2, "Business name is required").max(120, "Name is too long"),
	contactTitle: nameSchemaParts.title,
	contactFirstName: nameSchemaParts.firstName,
	contactSurname: nameSchemaParts.surname,
	addressParts: postalAddressSchema,
	phone: z.string().trim().max(40).default(""),
	email: z
		.string()
		.trim()
		.max(200)
		.default("")
		.refine((v) => !v || z.email().safeParse(v).success, "Please enter a valid email address."),
	bankDetails: z.object({
		bank: z.string().trim().max(120).default(""),
		accountNumber: z
			.string()
			.trim()
			.default("")
			.refine((v) => !v || /^\d{10}$/.test(v), "Account number must be 10 digits."),
		accountName: z.string().trim().max(120).default(""),
	}),
	notes: z.string().trim().max(2000).default(""),
});

const materialSchema = z.object({
	sku: z.string().trim().min(1),
	price: z.number().nonnegative("Price cannot be negative").max(MAX_MONEY),
	leadDays: z.number().int("Enter whole days").min(0).max(999),
	minOrder: z.string().trim().max(120).default(""),
});

const rating = z.number().int().min(1).max(5);
const ratingSchema = materialSchema.omit({ sku: true }).extend({
	ratingNote: z.string().trim().max(1000).default(""),
	ratings: z.object({ quality: rating, reliability: rating, availability: rating }),
	preferred: z.boolean(),
});

/** The short area for the suppliers table, e.g. "Sango-Ota, Ogun". */
const areaOf = (a: PostalAddress) =>
	[a.area || a.city, a.state || (a.area ? a.city : "")].filter(Boolean).join(", ") ||
	countryName(a.country);

function revalidateProcurement(id?: string) {
	// The layout covers every supplier page, so bulk changes (import, preferred
	// supplier cleared) refresh the detail pages too.
	revalidatePath("/suppliers", "layout");
	if (id) revalidatePath(`/suppliers/${id}`);
	revalidatePath("/inventory");
	revalidatePath("/purchase-orders", "layout");
	revalidatePath("/cost-requests");
	revalidatePath("/finance");
	revalidatePath("/");
}

const detailsColumns = (d: z.output<typeof detailsSchema>) => ({
	business: d.business,
	contact: joinName({ firstName: d.contactFirstName, surname: d.contactSurname }),
	contact_title: d.contactTitle,
	contact_first_name: d.contactFirstName,
	contact_surname: d.contactSurname,
	address: addressLine(d.addressParts),
	address_parts: d.addressParts,
	area: areaOf(d.addressParts),
	phone: d.phone,
	email: d.email,
	bank_name: d.bankDetails.bank,
	account_number: d.bankDetails.accountNumber,
	account_name: d.bankDetails.accountName,
	notes: d.notes,
});

const maskAccount = (acc: string) => (acc.length >= 4 ? `•••• ${acc.slice(-4)}` : acc || "—");

async function notifyAccountingBankChange(
	supplierId: string,
	business: string,
	actorId: string,
	actorName: string,
) {
	if (!hasAdminClient()) return;
	const admin = createAdminClient();
	const { data: roleRows } = await admin
		.from("user_roles")
		.select("user_id")
		.eq("role", "accounting");
	const ids = [...new Set((roleRows ?? []).map((r) => r.user_id as string))].filter(
		(uid) => uid !== actorId,
	);
	await Promise.all(
		ids.map((userId) =>
			notifyUser({
				userId,
				eventId: "supplier_bank_changed",
				title: `Bank details changed: ${business}`,
				body: `${actorName} updated bank details for ${business}. Please confirm by phone before the next payment.`,
				href: `/suppliers/${supplierId}`,
				entityType: "supplier",
				entityId: supplierId,
			}),
		),
	);
}

/** Finds the highest-scoring remaining active supplier for `sku` (excluding `excludeSupplierId`). */
async function bestOtherSupplierFor(
	supabase: Awaited<ReturnType<typeof createClient>>,
	sku: string,
	excludeSupplierId: string,
): Promise<string | null> {
	const { data: others } = await supabase
		.from("supplier_materials")
		.select("supplier_id, quality, reliability, availability, suppliers!inner(is_active)")
		.eq("sku", sku)
		.neq("supplier_id", excludeSupplierId)
		.eq("suppliers.is_active", true);

	const best = (others ?? [])
		.map((o) => ({
			id: o.supplier_id as string,
			score:
				scoreOf(
					o.quality === null
						? null
						: {
								quality: Number(o.quality),
								reliability: Number(o.reliability),
								availability: Number(o.availability),
							},
				) ?? -1,
		}))
		.sort((a, b) => b.score - a.score)[0];

	return best?.id ?? null;
}

/** Atomically syncs BOTH `supplier_materials.is_preferred` AND `parts.supplier_id`. */
async function setPreferred(sku: string, id: string | null): Promise<string | null> {
	const supabase = await createClient();
	const { error } = await supabase.rpc("set_preferred_supplier", {
		p_sku: sku,
		p_supplier_id: id ?? "",
	});
	return error?.message ?? null;
}

const importSupplierRowSchema = z.object({
	business: z.string().trim().min(2, "Business name is required").max(120, "Name is too long"),
	contactTitle: z.string().trim().max(30).default(""),
	contactFirstName: z.string().trim().max(80).default(""),
	contactSurname: z.string().trim().max(80).default(""),
	phone: z.string().trim().max(40).default(""),
	email: z
		.string()
		.trim()
		.max(200)
		.default("")
		.refine((v) => !v || z.email().safeParse(v).success, "Please enter a valid email address."),
	address: z.string().trim().max(400).default(""),
	street: z.string().trim().max(300).default(""),
	area: z.string().trim().max(120).default(""),
	city: z.string().trim().max(120).default(""),
	state: z.string().trim().max(120).default(""),
	country: z.string().trim().max(2).default(""),
	bank: z.string().trim().max(120).default(""),
	accountNumber: z
		.string()
		.trim()
		.default("")
		.refine((v) => !v || /^\d{10}$/.test(v), "Account number must be 10 digits."),
	accountName: z.string().trim().max(120).default(""),
	notes: z.string().trim().max(2000).default(""),
});

const importSuppliersSchema = z.object({
	rows: z.array(importSupplierRowSchema).min(1, "Add at least one supplier row.").max(500),
});

export type SupplierImportInput = z.input<typeof importSuppliersSchema>;

/** Imports suppliers from a CSV: updates matching active businesses and adds new ones. */
export async function importSuppliersAction(
	raw: SupplierImportInput,
): Promise<
	ActionResult<{ created: number; updated: number; skipped: number; bankChanges: number }>
> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);

	const parsed = importSuppliersSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid supplier rows.");

	const supabase = await createClient();
	const { data: existing, error: readError } = await supabase
		.from("suppliers")
		.select("id, business, is_active, bank_name, account_number, account_name");
	if (readError) return fail(readError.message);

	const takenIds = new Set((existing ?? []).map((s) => s.id as string));
	const byBusiness = new Map(
		(existing ?? []).map((s) => [
			(s.business as string).trim().toLowerCase(),
			{
				id: s.id as string,
				business: s.business as string,
				isActive: Boolean(s.is_active),
				bankName: (s.bank_name as string) ?? "",
				accountNumber: (s.account_number as string) ?? "",
				accountName: (s.account_name as string) ?? "",
			},
		]),
	);

	// Deduplicate CSV rows by case-insensitive business name (last row wins)
	const deduped = [
		...new Map(parsed.data.rows.map((r) => [r.business.toLowerCase(), r])).values(),
	];

	let created = 0;
	let updated = 0;
	let skipped = 0;
	let bankChanges = 0;

	for (const row of deduped) {
		const hasStructuredAddress = Boolean(row.street || row.city || row.state || row.area);
		// Unknown or blank codes fall back to Nigeria, like the address form
		const code = row.country.toUpperCase();
		const country = isCountry(code) ? code : DEFAULT_COUNTRY;
		const addressParts: PostalAddress | null = hasStructuredAddress
			? cleanAddress({
					...EMPTY_ADDRESS,
					country,
					street: row.street,
					area: row.area,
					city: row.city,
					state: row.state,
				})
			: null;
		const formattedAddress = addressParts ? addressLine(addressParts) : row.address;
		const shortArea = addressParts ? areaOf(addressParts) : row.area;
		const contact = joinName({
			firstName: row.contactFirstName,
			surname: row.contactSurname,
		});

		const match = byBusiness.get(row.business.toLowerCase());
		if (match) {
			if (!match.isActive) {
				skipped++;
				continue;
			}

			const nextBank = row.bank || match.bankName;
			const nextAccNum = row.accountNumber || match.accountNumber;
			const nextAccName = row.accountName || match.accountName;
			const bankChanged =
				nextBank !== match.bankName ||
				nextAccNum !== match.accountNumber ||
				nextAccName !== match.accountName;

			const patch: Record<string, unknown> = {
				business: row.business,
				...(contact ? { contact } : {}),
				...(row.contactTitle ? { contact_title: row.contactTitle } : {}),
				...(row.contactFirstName ? { contact_first_name: row.contactFirstName } : {}),
				...(row.contactSurname ? { contact_surname: row.contactSurname } : {}),
				...(formattedAddress ? { address: formattedAddress } : {}),
				...(addressParts ? { address_parts: addressParts } : {}),
				...(shortArea ? { area: shortArea } : {}),
				...(row.phone ? { phone: row.phone } : {}),
				...(row.email ? { email: row.email } : {}),
				...(row.bank ? { bank_name: row.bank } : {}),
				...(row.accountNumber ? { account_number: row.accountNumber } : {}),
				...(row.accountName ? { account_name: row.accountName } : {}),
				...(row.notes ? { notes: row.notes } : {}),
			};

			const { error: upError } = await supabase
				.from("suppliers")
				.update(patch)
				.eq("id", match.id);
			if (upError) {
				// Rows before this one were saved: show them.
				if (created + updated > 0) revalidateProcurement();
				return fail(`Failed on ${row.business}: ${upError.message}`);
			}
			updated++;

			if (bankChanged) {
				bankChanges++;
				await Promise.all([
					supabase.from("audit_logs").insert({
						actor_id: actor.id,
						action: "supplier.bank_changed",
						entity_type: "supplier",
						entity_id: match.id,
						old_values: {
							bank_name: match.bankName,
							account_number: maskAccount(match.accountNumber),
							account_name: match.accountName,
						},
						new_values: {
							business: row.business,
							bank_name: nextBank,
							account_number: maskAccount(nextAccNum),
							account_name: nextAccName,
							source: "supplier_csv_import",
						},
					}),
					notifyAccountingBankChange(match.id, row.business, actor.id, actor.name),
				]);
			} else {
				await supabase.from("audit_logs").insert({
					actor_id: actor.id,
					action: "supplier.updated",
					entity_type: "supplier",
					entity_id: match.id,
					new_values: { business: row.business, source: "supplier_csv_import" },
				});
			}
		} else {
			const id = slugFor(row.business, takenIds);
			takenIds.add(id);

			const { error: insError } = await supabase.from("suppliers").insert({
				id,
				business: row.business,
				contact,
				contact_title: row.contactTitle,
				contact_first_name: row.contactFirstName,
				contact_surname: row.contactSurname,
				address: formattedAddress,
				address_parts: addressParts,
				area: shortArea,
				phone: row.phone,
				email: row.email,
				bank_name: row.bank,
				account_number: row.accountNumber,
				account_name: row.accountName,
				notes: row.notes,
				created_by: actor.id,
			});
			if (insError) {
				// Rows before this one were saved: show them.
				if (created + updated > 0) revalidateProcurement();
				return fail(`Failed on ${row.business}: ${insError.message}`);
			}
			created++;

			await supabase.from("audit_logs").insert({
				actor_id: actor.id,
				action: "supplier.created",
				entity_type: "supplier",
				entity_id: id,
				new_values: { business: row.business, source: "supplier_csv_import" },
			});
		}
	}

	revalidateProcurement();
	return { ok: true, data: { created, updated, skipped, bankChanges } };
}

export async function createSupplierAction(
	raw: z.input<typeof detailsSchema>,
): Promise<ActionResult<{ id: string }>> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);
	const parsed = detailsSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid supplier.");

	const supabase = await createClient();
	const { data: existing, error: readError } = await supabase
		.from("suppliers")
		.select("id, business, is_active");
	if (readError) return fail(readError.message);

	const duplicate = (existing ?? []).find(
		(s) => (s.business as string).trim().toLowerCase() === parsed.data.business.toLowerCase(),
	);
	if (duplicate) {
		return fail(
			duplicate.is_active
				? `A supplier named "${parsed.data.business}" already exists.`
				: `"${parsed.data.business}" was previously removed. Restore it from the Removed suppliers section instead.`,
		);
	}

	const id = slugFor(parsed.data.business, new Set((existing ?? []).map((s) => s.id as string)));

	const { error } = await supabase
		.from("suppliers")
		.insert({ id, ...detailsColumns(parsed.data), created_by: actor.id });
	if (error) return fail(error.message);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "supplier.created",
		entity_type: "supplier",
		entity_id: id,
		new_values: { business: parsed.data.business },
	});

	revalidateProcurement();
	return { ok: true, data: { id } };
}

export async function updateSupplierAction(
	id: string,
	raw: z.input<typeof detailsSchema>,
): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);
	const parsed = detailsSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid supplier.");

	const supabase = await createClient();
	const { data: before, error: readError } = await supabase
		.from("suppliers")
		.select("business, bank_name, account_number, account_name")
		.eq("id", id)
		.maybeSingle();
	if (readError) return fail(readError.message);
	if (!before) return fail("Supplier not found.");

	const { error } = await supabase
		.from("suppliers")
		.update(detailsColumns(parsed.data))
		.eq("id", id);
	if (error) return fail(error.message);

	const bankChanged =
		// Missing values count as blank, so saving untouched details isn't a "change"
		(before.bank_name ?? "") !== parsed.data.bankDetails.bank ||
		(before.account_number ?? "") !== parsed.data.bankDetails.accountNumber ||
		(before.account_name ?? "") !== parsed.data.bankDetails.accountName;

	await Promise.all([
		supabase.from("audit_logs").insert({
			actor_id: actor.id,
			action: bankChanged ? "supplier.bank_changed" : "supplier.updated",
			entity_type: "supplier",
			entity_id: id,
			old_values: bankChanged
				? {
						bank_name: before.bank_name,
						account_number: maskAccount(String(before.account_number ?? "")),
						account_name: before.account_name,
					}
				: { business: before.business },
			new_values: bankChanged
				? {
						business: parsed.data.business,
						bank_name: parsed.data.bankDetails.bank,
						account_number: maskAccount(parsed.data.bankDetails.accountNumber),
						account_name: parsed.data.bankDetails.accountName,
					}
				: { business: parsed.data.business },
		}),
		bankChanged
			? notifyAccountingBankChange(id, parsed.data.business, actor.id, actor.name)
			: null,
	]);

	revalidateProcurement(id);
	return { ok: true };
}

/** Deactivates the supplier (preserving past POs), removes its catalogue rows, and hands off preferred parts. */
export async function deleteSupplierAction(id: string): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);

	const supabase = await createClient();
	const [{ data: supplier, error: supError }, { data: affectedParts, error: partsError }] =
		await Promise.all([
			supabase.from("suppliers").select("id, business").eq("id", id).maybeSingle(),
			supabase.from("parts").select("sku").eq("supplier_id", id),
		]);
	if (supError) return fail(supError.message);
	if (partsError) return fail(partsError.message);
	if (!supplier) return fail("Supplier not found.");

	const { error: linkError } = await supabase
		.from("supplier_materials")
		.delete()
		.eq("supplier_id", id);
	if (linkError) return fail(linkError.message);

	const { error } = await supabase.from("suppliers").update({ is_active: false }).eq("id", id);
	if (error) return fail(error.message);

	// Reassign parts that pointed to this supplier to the best remaining active supplier (or null)
	for (const part of affectedParts ?? []) {
		const sku = part.sku as string;
		const nextId = await bestOtherSupplierFor(supabase, sku, id);
		const prefErr = await setPreferred(sku, nextId);
		if (prefErr) {
			console.error(`Failed to reassign preferred supplier for ${sku}:`, prefErr);
		}
	}

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "supplier.deleted",
		entity_type: "supplier",
		entity_id: id,
		old_values: { business: supplier.business },
	});

	revalidateProcurement(id);
	return { ok: true };
}

/** Restores a previously deactivated supplier so it can be ordered from again. */
export async function restoreSupplierAction(id: string): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("suppliers")
		.update({ is_active: true })
		.eq("id", id)
		.eq("is_active", false)
		.select("id, business");
	if (error) return fail(error.message);
	if (!data?.length) return fail("Supplier not found or already active.");

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "supplier.restored",
		entity_type: "supplier",
		entity_id: id,
		new_values: { business: data[0].business },
	});

	revalidateProcurement(id);
	return { ok: true };
}

export async function addSupplierMaterialAction(
	id: string,
	raw: z.input<typeof materialSchema>,
): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);
	const parsed = materialSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid material.");

	const price = round2(parsed.data.price);
	const supabase = await createClient();

	const [{ data: sup, error: supError }, { data: part, error: partError }] = await Promise.all([
		supabase.from("suppliers").select("id").eq("id", id).eq("is_active", true).maybeSingle(),
		supabase.from("parts").select("sku, supplier_id").eq("sku", parsed.data.sku).maybeSingle(),
	]);
	if (supError) return fail(supError.message);
	if (partError) return fail(partError.message);
	if (!sup) return fail("Supplier not found or inactive.");
	if (!part) return fail(`Part ${parsed.data.sku} not found in inventory.`);

	const { error } = await supabase.from("supplier_materials").upsert(
		{
			supplier_id: id,
			sku: parsed.data.sku,
			price,
			lead_days: parsed.data.leadDays,
			min_order: parsed.data.minOrder,
		},
		{ onConflict: "supplier_id,sku" },
	);
	if (error) return fail(error.message);

	// If the part has no preferred supplier yet, make this supplier preferred on both sides
	if (!part.supplier_id) {
		const prefErr = await setPreferred(parsed.data.sku, id);
		if (prefErr) return fail(prefErr);
	}

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "supplier_material.added",
		entity_type: "supplier",
		entity_id: id,
		new_values: { sku: parsed.data.sku, price, lead_days: parsed.data.leadDays },
	});

	revalidateProcurement(id);
	return { ok: true };
}

export async function removeSupplierMaterialAction(id: string, sku: string): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);

	const supabase = await createClient();
	const [{ data: part, error: partError }, { error }] = await Promise.all([
		supabase.from("parts").select("supplier_id").eq("sku", sku).maybeSingle(),
		supabase.from("supplier_materials").delete().eq("supplier_id", id).eq("sku", sku),
	]);
	if (partError) return fail(partError.message);
	if (error) return fail(error.message);

	// If this supplier was the part's preferred supplier, hand off to the best remaining active supplier (or null)
	if (part?.supplier_id === id) {
		const nextId = await bestOtherSupplierFor(supabase, sku, id);
		const prefErr = await setPreferred(sku, nextId);
		if (prefErr) return fail(prefErr);
	}

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "supplier_material.removed",
		entity_type: "supplier",
		entity_id: id,
		old_values: { sku },
	});

	revalidateProcurement(id);
	return { ok: true };
}

export async function setPreferredSupplierAction(
	sku: string,
	id: string | null,
): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);
	const error = await setPreferred(sku, id);
	if (error) return fail(error);

	const supabase = await createClient();
	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "supplier.preferred_changed",
		entity_type: "part",
		entity_id: sku,
		new_values: { supplier_id: id },
	});

	revalidateProcurement(id ?? undefined);
	return { ok: true };
}

export async function rateSupplierMaterialAction(
	id: string,
	sku: string,
	raw: z.input<typeof ratingSchema>,
): Promise<ActionResult> {
	const actor = await userWith("materials.edit");
	if (!actor) return fail(NO_ACCESS);
	if (typeof id !== "string" || !id.trim() || typeof sku !== "string" || !sku.trim()) {
		return fail("Invalid supplier or part.");
	}
	const parsed = ratingSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid rating.");
	const d = parsed.data;
	const price = round2(d.price);

	const supabase = await createClient();
	const { data: supplier } = await supabase
		.from("suppliers")
		.select("id")
		.eq("id", id)
		.eq("is_active", true)
		.maybeSingle();
	if (!supplier) return fail("Supplier not found.");

	const { data: before } = await supabase
		.from("supplier_materials")
		.select("is_preferred")
		.eq("supplier_id", id)
		.eq("sku", sku)
		.maybeSingle();

	const { error } = await supabase.from("supplier_materials").upsert(
		{
			supplier_id: id,
			sku,
			price,
			lead_days: d.leadDays,
			min_order: d.minOrder,
			quality: d.ratings.quality,
			reliability: d.ratings.reliability,
			availability: d.ratings.availability,
			rating_note: d.ratingNote,
			rated_on: lagosToday(),
			rated_by: actor.name,
		},
		{ onConflict: "supplier_id,sku" },
	);
	if (error) return fail(error.message);

	let preferError: string | null = null;
	if (d.preferred) {
		preferError = await setPreferred(sku, id);
	} else if (before?.is_preferred) {
		const nextId = await bestOtherSupplierFor(supabase, sku, id);
		preferError = await setPreferred(sku, nextId);
	}
	if (preferError) return fail(preferError);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "supplier_material.rated",
		entity_type: "supplier",
		entity_id: id,
		new_values: {
			sku,
			price,
			lead_days: d.leadDays,
			ratings: d.ratings,
			preferred: d.preferred,
		},
	});

	revalidateProcurement(id);
	return { ok: true };
}
