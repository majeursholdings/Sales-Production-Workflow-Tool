"use server";

import { exactIMatch } from "@/lib/likePattern";
import { lagosNow, lagosToday } from "@/lib/lagosTime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { MAINTENANCE_TYPES, slugOf } from "@/lib/machines";
import { notifyUser } from "@/lib/notifications";
import { wholeNaira } from "@/lib/quoteBuilder";
import { isOwnerAppRole, type AppRole } from "@/lib/roles";
import { isValidStorageUrl } from "@/lib/storage";
import { removeStorageUrls } from "@/lib/storageServer";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const NO_ACCESS = "You don't have permission to change machines.";
const OWNERS_ONLY = "Only the MD or GM can delete or restore machines and maintenance records.";
const MAX_MONEY = 1_000_000_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Production, procurement and the MD or GM look after machines. */
async function machineEditor() {
	return (await userWith("work_orders.edit_status")) ?? (await userWith("materials.edit"));
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");

const machinePhotoUrl = z
	.string()
	.trim()
	.refine((u) => !u || isValidStorageUrl(u, "machines"), "Invalid machine photo URL.");

const detailsSchema = z.object({
	name: z.string().trim().min(1, "Machine name is required").max(120, "Name is too long"),
	serialNumber: z
		.string()
		.trim()
		.min(1, "Serial number is required")
		.max(120, "Serial number is too long"),
	location: z.string().trim().min(1, "Location is required").max(120, "Location is too long"),
	bought: z.string().trim().min(1, "When it was bought is required").max(60),
	serviceEveryMonths: z.number().int().min(1).max(24),
	hourlyCost: z.number().nonnegative("Hourly cost cannot be negative").max(MAX_MONEY),
	notes: z.string().trim().max(2000).default(""),
	photoUrl: machinePhotoUrl.default(""),
});

const updateSchema = detailsSchema.extend({
	condition: z.enum(["working", "out_of_service"]),
});

const maintenanceSchema = z.object({
	type: z.enum(MAINTENANCE_TYPES),
	date: isoDate.refine((d) => d <= lagosToday(), "Maintenance date cannot be in the future."),
	doneBy: z.string().trim().min(1, "Say who did it").max(120),
	cost: z.number().nonnegative("Cost can't be below ₦0").max(MAX_MONEY),
	notes: z.string().trim().max(2000).default(""),
	photos: z
		.array(
			z
				.string()
				.refine((u) => isValidStorageUrl(u, "machines"), "Invalid maintenance photo URL."),
		)
		.max(6)
		.default([]),
	nextService: isoDate.optional(),
	backInService: z.boolean().optional(),
});

function revalidateMachines(id?: string) {
	revalidatePath("/machines");
	if (id) revalidatePath(`/machines/${id}`);
	revalidatePath("/work-orders", "layout");
	revalidatePath("/finance");
	revalidatePath("/");
}

async function notifyRoles(
	roles: AppRole[],
	payload: {
		eventId: string;
		title: string;
		body: string;
		href: string;
		entityId: string;
	},
	excludeUserId: string,
) {
	if (!hasAdminClient() || roles.length === 0) return;
	const admin = createAdminClient();
	const { data: roleRows } = await admin.from("user_roles").select("user_id").in("role", roles);
	const ids = [...new Set((roleRows ?? []).map((r) => r.user_id as string))].filter(
		(uid) => uid !== excludeUserId,
	);
	await Promise.all(
		ids.map((userId) =>
			notifyUser({
				userId,
				eventId: payload.eventId,
				title: payload.title,
				body: payload.body,
				href: payload.href,
				entityType: "machine",
				entityId: payload.entityId,
			}),
		),
	);
}

export async function createMachineAction(
	raw: z.input<typeof detailsSchema>,
): Promise<ActionResult<{ id: string }>> {
	const actor = await machineEditor();
	if (!actor) return fail(NO_ACCESS);
	const parsed = detailsSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid machine.");
	const d = parsed.data;
	const hourlyCost = actor.roleKey === "production" ? 0 : round2(d.hourlyCost);

	const supabase = await createClient();
	const { data: existing, error: readError } = await supabase
		.from("machines")
		.select("id, name, serial_number, is_archived");
	if (readError) return fail(readError.message);

	const duplicateSerial = (existing ?? []).find(
		(m) =>
			!m.is_archived &&
			String(m.serial_number ?? "")
				.trim()
				.toLowerCase() === d.serialNumber.toLowerCase(),
	);
	if (duplicateSerial) {
		return fail(
			`Serial number "${d.serialNumber}" is already assigned to ${duplicateSerial.name}.`,
		);
	}

	const taken = new Set((existing ?? []).map((m) => m.id as string));
	const base = slugOf(d.name) || "machine";
	let id = base;
	for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;

	const { error } = await supabase.from("machines").insert({
		id,
		name: d.name,
		serial_number: d.serialNumber,
		location: d.location,
		bought: d.bought,
		service_every_months: d.serviceEveryMonths,
		// Production doesn't see or set what machine time costs
		hourly_cost: hourlyCost,
		notes: d.notes,
		photo_url: d.photoUrl,
		condition: "working",
		next_service: lagosNow().add(d.serviceEveryMonths, "month").format("YYYY-MM-DD"),
		created_by: actor.id,
	});
	if (error) {
		return fail(
			error.code === "23505"
				? `Serial number "${d.serialNumber}" is already in use.`
				: error.message,
		);
	}

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "machine.created",
		entity_type: "machine",
		entity_id: id,
		new_values: { name: d.name, serial_number: d.serialNumber, hourly_cost: hourlyCost },
	});

	revalidateMachines();
	return { ok: true, data: { id } };
}

export async function updateMachineAction(
	id: string,
	raw: z.input<typeof updateSchema>,
): Promise<ActionResult> {
	const actor = await machineEditor();
	if (!actor) return fail(NO_ACCESS);
	const parsed = updateSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid machine.");
	const d = parsed.data;
	const nextHourlyCost = round2(d.hourlyCost);

	const supabase = await createClient();
	const [{ data: before, error: readError }, { data: duplicateSerial }] = await Promise.all([
		supabase
			.from("machines")
			.select("name, condition, next_service, hourly_cost, photo_url")
			.eq("id", id)
			.eq("is_archived", false)
			.maybeSingle(),
		supabase
			.from("machines")
			.select("id, name")
			.eq("is_archived", false)
			.neq("id", id)
			.filter("serial_number", "imatch", exactIMatch(d.serialNumber))
			.limit(1)
			.maybeSingle(),
	]);
	if (readError) return fail(readError.message);
	if (!before) return fail("That machine no longer exists.");
	if (duplicateSerial) {
		return fail(
			`Serial number "${d.serialNumber}" is already assigned to ${duplicateSerial.name}.`,
		);
	}

	// Out of service waits on a repair, not a date; back in service starts the clock again
	const nextService =
		d.condition === "out_of_service"
			? null
			: (before.next_service ??
				lagosNow().add(d.serviceEveryMonths, "month").format("YYYY-MM-DD"));

	const { error } = await supabase
		.from("machines")
		.update({
			name: d.name,
			serial_number: d.serialNumber,
			location: d.location,
			bought: d.bought,
			service_every_months: d.serviceEveryMonths,
			...(actor.roleKey === "production" ? {} : { hourly_cost: nextHourlyCost }),
			notes: d.notes,
			photo_url: d.photoUrl,
			condition: d.condition,
			next_service: nextService,
		})
		.eq("id", id);
	if (error) {
		return fail(
			error.code === "23505"
				? `Serial number "${d.serialNumber}" is already in use.`
				: error.message,
		);
	}

	if (before.photo_url && before.photo_url !== d.photoUrl) {
		await removeStorageUrls(supabase, [before.photo_url as string], "machines");
	}

	const costChanged =
		actor.roleKey !== "production" && Number(before.hourly_cost) !== nextHourlyCost;
	const wentDown = before.condition !== "out_of_service" && d.condition === "out_of_service";

	await Promise.all([
		before.condition !== d.condition || costChanged
			? supabase.from("audit_logs").insert({
					actor_id: actor.id,
					action: "machine.updated",
					entity_type: "machine",
					entity_id: id,
					old_values: {
						condition: before.condition,
						hourly_cost: Number(before.hourly_cost),
					},
					new_values: {
						condition: d.condition,
						hourly_cost: costChanged ? nextHourlyCost : Number(before.hourly_cost),
					},
				})
			: null,
		wentDown
			? notifyRoles(
					["md", "gm"],
					{
						eventId: "machine_out_of_service",
						title: `${d.name} marked out of service`,
						body: d.notes
							? `${actor.name} marked ${d.name} out of service: ${d.notes}`
							: `${actor.name} marked ${d.name} out of service.`,
						href: `/machines/${id}`,
						entityId: id,
					},
					actor.id,
				)
			: null,
	]);

	revalidateMachines(id);
	return { ok: true };
}

/** Machines are archived rather than deleted, so machine time already logged keeps its machine. */
export async function deleteMachineAction(id: string): Promise<ActionResult> {
	const actor = await machineEditor();
	if (!actor) return fail(NO_ACCESS);
	if (!isOwnerAppRole(actor.roleKey)) return fail(OWNERS_ONLY);

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("machines")
		.update({ is_archived: true })
		.eq("id", id)
		.select("name")
		.maybeSingle();
	if (error) return fail(error.message);
	if (!data) return fail("That machine no longer exists.");

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "machine.deleted",
		entity_type: "machine",
		entity_id: id,
		old_values: { name: data.name },
	});

	revalidateMachines(id);
	return { ok: true };
}

/** Restores an archived machine (MD or GM only). */
export async function restoreMachineAction(id: string): Promise<ActionResult> {
	const actor = await machineEditor();
	if (!actor) return fail(NO_ACCESS);
	if (!isOwnerAppRole(actor.roleKey)) return fail(OWNERS_ONLY);

	const supabase = await createClient();
	const { data: target, error: readError } = await supabase
		.from("machines")
		.select("id, name, serial_number, is_archived")
		.eq("id", id)
		.maybeSingle();
	if (readError) return fail(readError.message);
	if (!target || !target.is_archived) return fail("Machine not found or already active.");

	if (target.serial_number) {
		const { data: conflict } = await supabase
			.from("machines")
			.select("name")
			.eq("is_archived", false)
			.filter("serial_number", "imatch", exactIMatch(target.serial_number as string))
			.limit(1)
			.maybeSingle();
		if (conflict) {
			return fail(
				`Cannot restore: serial number "${target.serial_number}" is now used by ${conflict.name}.`,
			);
		}
	}

	const { error } = await supabase.from("machines").update({ is_archived: false }).eq("id", id);
	if (error) return fail(error.message);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "machine.restored",
		entity_type: "machine",
		entity_id: id,
		new_values: { name: target.name },
	});

	revalidateMachines(id);
	return { ok: true };
}

export async function logMaintenanceAction(
	machineId: string,
	raw: z.input<typeof maintenanceSchema>,
): Promise<ActionResult> {
	const actor = await machineEditor();
	if (!actor) return fail(NO_ACCESS);
	const parsed = maintenanceSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid record.");
	const d = parsed.data;
	const cost = round2(d.cost);

	const supabase = await createClient();
	const { data: machine, error: readError } = await supabase
		.from("machines")
		.select("name, condition")
		.eq("id", machineId)
		.eq("is_archived", false)
		.maybeSingle();
	if (readError) return fail(readError.message);
	if (!machine) return fail("That machine no longer exists.");

	const { error } = await supabase.from("machine_maintenance").insert({
		machine_id: machineId,
		done_on: d.date,
		type: d.type,
		notes: d.notes,
		done_by: d.doneBy,
		logged_by: actor.name,
		logged_by_id: actor.id,
		cost,
		photo_urls: d.photos,
		photo_count: d.photos.length,
	});
	if (error) return fail(error.message);

	// A machine that was out of service stays that way until someone says it's working again
	const working = machine.condition === "working" || !!d.backInService;
	const { error: updateError } = await supabase
		.from("machines")
		.update({
			condition: working ? "working" : "out_of_service",
			// Out of service: no next service. Working: a new date if one was given,
			// otherwise the existing one stays.
			...(!working
				? { next_service: null }
				: d.nextService
					? { next_service: d.nextService }
					: {}),
		})
		.eq("id", machineId);
	if (updateError) return fail(updateError.message);

	const backInService = machine.condition !== (working ? "working" : "out_of_service");
	await Promise.all([
		supabase.from("audit_logs").insert({
			actor_id: actor.id,
			action: backInService ? "machine.back_in_service" : "machine.maintenance_logged",
			entity_type: "machine",
			entity_id: machineId,
			new_values: { type: d.type, done_on: d.date, done_by: d.doneBy, cost },
		}),
		cost > 0
			? notifyRoles(
					["accounting"],
					{
						eventId: "machine_maintenance_cost",
						title: `Maintenance logged: ${machine.name} (${wholeNaira(cost)})`,
						body: `${actor.name} logged ${d.type.toLowerCase()} by ${d.doneBy} on ${machine.name} (${wholeNaira(cost)}). Record it as an expense in Finance.`,
						href: `/machines/${machineId}`,
						entityId: machineId,
					},
					actor.id,
				)
			: null,
	]);

	revalidateMachines(machineId);
	return { ok: true };
}

export async function updateMaintenanceAction(
	machineId: string,
	recordId: string,
	raw: z.input<typeof maintenanceSchema>,
): Promise<ActionResult> {
	const actor = await machineEditor();
	if (!actor) return fail(NO_ACCESS);
	const parsed = maintenanceSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid record.");
	const d = parsed.data;
	const cost = round2(d.cost);

	const supabase = await createClient();
	const [{ data: before, error: readError }, { data: machine }] = await Promise.all([
		supabase
			.from("machine_maintenance")
			.select("type, done_on, cost, photo_urls")
			.eq("id", recordId)
			.eq("machine_id", machineId)
			.maybeSingle(),
		supabase.from("machines").select("name").eq("id", machineId).maybeSingle(),
	]);
	if (readError) return fail(readError.message);
	if (!before) return fail("That record no longer exists.");

	const { data, error } = await supabase
		.from("machine_maintenance")
		.update({
			done_on: d.date,
			type: d.type,
			notes: d.notes,
			done_by: d.doneBy,
			cost,
			photo_urls: d.photos,
			photo_count: d.photos.length,
		})
		.eq("id", recordId)
		.eq("machine_id", machineId)
		.select("id");
	if (error) return fail(error.message);
	if (!data?.length) return fail("That record no longer exists.");

	const beforePhotos = (before.photo_urls as string[] | null) ?? [];
	const kept = new Set(d.photos);
	const oldCost = Number(before.cost);

	await Promise.all([
		removeStorageUrls(
			supabase,
			beforePhotos.filter((url) => !kept.has(url)),
			"machines",
		),
		supabase.from("audit_logs").insert({
			actor_id: actor.id,
			action: "machine.maintenance_updated",
			entity_type: "machine",
			entity_id: machineId,
			old_values: { type: before.type, done_on: before.done_on, cost: oldCost },
			new_values: { type: d.type, done_on: d.date, cost },
		}),
		oldCost !== cost && cost > 0
			? notifyRoles(
					["accounting"],
					{
						eventId: "machine_maintenance_cost",
						title: `Maintenance cost updated: ${machine?.name ?? machineId} (${wholeNaira(cost)})`,
						body: `${actor.name} updated ${d.type.toLowerCase()} cost on ${machine?.name ?? machineId} from ${wholeNaira(oldCost)} to ${wholeNaira(cost)}.`,
						href: `/machines/${machineId}`,
						entityId: machineId,
					},
					actor.id,
				)
			: null,
	]);

	revalidateMachines(machineId);
	return { ok: true };
}

export async function deleteMaintenanceAction(
	machineId: string,
	recordId: string,
): Promise<ActionResult> {
	const actor = await machineEditor();
	if (!actor) return fail(NO_ACCESS);
	if (!isOwnerAppRole(actor.roleKey)) return fail(OWNERS_ONLY);

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("machine_maintenance")
		.delete()
		.eq("id", recordId)
		.eq("machine_id", machineId)
		.select("type, done_on, cost, photo_urls");
	if (error) return fail(error.message);
	if (!data?.length) return fail("That record no longer exists.");

	await removeStorageUrls(supabase, (data[0].photo_urls as string[] | null) ?? [], "machines");

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "machine.maintenance_deleted",
		entity_type: "machine",
		entity_id: machineId,
		old_values: data[0],
	});

	revalidateMachines(machineId);
	return { ok: true };
}
