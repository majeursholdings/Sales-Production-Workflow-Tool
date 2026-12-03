"use server";

import { lagosToday } from "@/lib/lagosTime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formatNaira } from "@/lib/currency";
import { addressLine } from "@/lib/address";
import { postalAddressSchema } from "@/lib/address/schema";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { getCompanyConfig } from "@/lib/data/companySettings";
import {
	getAssignablePeople,
	getJobCard,
	getQuotesWithoutJobCard,
	getWorkshopPeople,
	ownWorkshopName,
} from "@/lib/data/jobCards";
import {
	DELIVERY_STEP,
	STEP_NAMES,
	itemsSummary,
	kindOf,
	logTime,
	recordDelivery,
	sendBack,
	shortDate,
	type JobCard,
} from "@/lib/jobCards";
import { notifyUser, notifyRoles as sendRoleNotifications } from "@/lib/notifications";
import type { AppRole } from "@/lib/roles";
import { isValidStorageUrl } from "@/lib/storage";
import { createClient } from "@/utils/supabase/server";

const NO_ACCESS = "You don't have permission to change job cards.";
const NOT_ASSIGNED = "You can only update job cards you're assigned to. Ask the production lead.";
const CLOSED = "This job card is closed: its delivery was accepted.";

type Supabase = Awaited<ReturnType<typeof createClient>>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
const stepIndex = z
	.number()
	.int()
	.min(0)
	.max(STEP_NAMES.length - 1);
const hours = z.number().positive("Hours must be more than 0").max(1000);

function revalidateJobCards(number?: string) {
	revalidatePath("/work-orders");
	if (number) revalidatePath(`/work-orders/${number}`);
	// Machine time feeds Machines; parts feed Inventory and purchase orders; quotes & dashboard reflect status
	revalidatePath("/machines", "layout");
	revalidatePath("/inventory");
	revalidatePath("/purchase-orders", "layout");
	revalidatePath("/quotes", "layout");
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
	await sendRoleNotifications(roles, { ...payload, entityType: "job_card" }, excludeUserId);
}

async function openCard(number: string): Promise<JobCard | string> {
	const card = await getJobCard(number);
	if (!card) return "That job card no longer exists.";
	if (card.closed) return CLOSED;
	return card;
}

/**
 * Who may work on this card: the production lead (or a superadmin), or a
 * production team member assigned to it. The database checks the same.
 */
async function workerOn(card: JobCard) {
	const lead = await userWith("work_orders.edit_status");
	if (lead) return { actor: lead, lead: true };
	const member = await userWith("work_orders.work");
	if (member && card.assignees.some((a) => a.id === member.id)) {
		return { actor: member, lead: false };
	}
	return null;
}

/** Saves the step statuses that differ between the card before and after a change. */
async function saveStatuses(supabase: Supabase, before: JobCard, after: JobCard) {
	for (const [index, step] of after.steps.entries()) {
		if (step.status === before.steps[index].status) continue;
		const { error } = await supabase
			.from("job_card_steps")
			.update({ status: step.status })
			.eq("job_card", after.id)
			.eq("step_index", index);
		if (error) return error.message;
	}
	return null;
}

// ─── Create ──────────────────────────────────────────────────────────────────

const createSchema = z.object({
	quoteId: z.string().uuid("Pick a quote"),
	due: isoDate,
	addressParts: postalAddressSchema,
	note: z.string().trim().max(2000).default(""),
	plannedHours: z.array(z.number().nonnegative().max(10000)).length(STEP_NAMES.length),
	parts: z
		.array(
			z.object({
				sku: z.string().trim().min(1),
				qty: z.number().positive("Quantities must be more than 0").max(1_000_000),
			}),
		)
		.default([]),
});

export type NewJobCard = z.input<typeof createSchema>;

/**
 * Starts a job card from a quote whose deposit is paid: its items come from the
 * quote's current version, and its parts are reserved from stock straight away.
 */
export async function createJobCardAction(
	raw: NewJobCard,
): Promise<ActionResult<{ number: string; short: boolean }>> {
	const actor = await userWith("work_orders.edit_status");
	if (!actor) return fail(NO_ACCESS);
	const parsed = createSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid job card.");
	const d = parsed.data;

	const uniqueSkus = [...new Set(d.parts.map((p) => p.sku))];
	if (uniqueSkus.length !== d.parts.length) {
		return fail("Each part can only be listed once.");
	}

	const quote = (await getQuotesWithoutJobCard()).find((q) => q.id === d.quoteId);
	if (!quote) return fail("That quote already has a job card, or its deposit isn't paid yet.");
	if (quote.items.length === 0) return fail("That quote has no items to build.");

	const supabase = await createClient();
	if (uniqueSkus.length) {
		const { data: existingParts, error: partsErr } = await supabase
			.from("parts")
			.select("sku")
			.in("sku", uniqueSkus)
			.eq("is_archived", false);
		if (partsErr) return fail(partsErr.message);
		if ((existingParts ?? []).length !== uniqueSkus.length) {
			return fail("One of the selected parts is archived or no longer exists in inventory.");
		}
	}

	const { data: number, error } = await supabase.rpc("create_job_card", {
		p_card: {
			quote_id: quote.id,
			quote_number: quote.number,
			client_id: quote.clientId,
			client_name: quote.client,
			items_summary: itemsSummary(quote.items),
			icon: kindOf(quote.items[0].name),
			due: d.due,
			address: addressLine(d.addressParts),
			address_parts: d.addressParts,
			note: d.note,
		},
		p_items: quote.items.map((i) => ({ ...i, kind: kindOf(i.name) })),
		p_parts: d.parts,
		p_planned_hours: d.plannedHours,
		p_prefix: (await getCompanyConfig()).numbering.jobCard,
	});
	if (error) return fail(error.message);

	const jobNumber = number as string;
	const { data: firstStep } = await supabase
		.from("job_card_steps")
		.select("status")
		.eq("job_card", jobNumber)
		.eq("step_index", 0)
		.maybeSingle();

	const short = firstStep?.status === "blocked";

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "job_card.created",
		entity_type: "job_card",
		entity_id: jobNumber,
		new_values: {
			quote: quote.number,
			client: quote.client,
			due: d.due,
			parts_count: d.parts.length,
			short,
		},
	});

	await Promise.all([
		notifyRoles(
			["production"],
			{
				eventId: "job_card_created",
				title: `New job card ${jobNumber} started`,
				body: `${quote.client} (${itemsSummary(quote.items)}) — due ${shortDate(d.due)}.`,
				href: `/work-orders/${jobNumber}`,
				entityId: jobNumber,
			},
			actor.id,
		),
		short
			? notifyRoles(
					["procurement", "superadmin"],
					{
						eventId: "job_card_parts_short",
						title: `${jobNumber} is waiting on short parts`,
						body: `Cutting for ${quote.client} (${jobNumber}) is blocked until short parts are ordered and received.`,
						href: `/work-orders/${jobNumber}`,
						entityId: jobNumber,
					},
					actor.id,
				)
			: Promise.resolve(),
	]);

	revalidateJobCards(jobNumber);
	return { ok: true, data: { number: jobNumber, short } };
}

// ─── Details ─────────────────────────────────────────────────────────────────

const detailsSchema = z.object({
	due: isoDate,
	addressParts: postalAddressSchema,
	note: z.string().trim().max(2000).default(""),
	/** The day delivery is booked for, or null when it isn't booked. */
	bookedFor: isoDate.nullable(),
});

export type JobCardDetails = z.input<typeof detailsSchema>;

export async function updateJobCardAction(
	number: string,
	raw: JobCardDetails,
): Promise<ActionResult> {
	const actor = await userWith("work_orders.edit_status");
	if (!actor) return fail(NO_ACCESS);
	const parsed = detailsSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid details.");
	const d = parsed.data;

	const card = await openCard(number);
	if (typeof card === "string") return fail(card);

	// A rejected delivery stays rejected until it's re-booked
	const delivery =
		d.bookedFor !== null
			? {
					delivery_state: "booked",
					delivery_note: `Booked for ${shortDate(d.bookedFor)}`,
					delivery_booked_for: d.bookedFor,
				}
			: card.delivery.state === "booked"
				? {
						delivery_state: "not_booked",
						delivery_note: "Not booked",
						delivery_booked_for: null,
					}
				: {};

	const supabase = await createClient();
	const { error } = await supabase
		.from("job_cards")
		.update({
			due: d.due,
			address: addressLine(d.addressParts),
			address_parts: d.addressParts,
			note: d.note,
			...delivery,
		})
		.eq("number", number);
	if (error) return fail(error.message);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "job_card.updated",
		entity_type: "job_card",
		entity_id: number,
		old_values: {
			due: card.due,
			booked_for: card.delivery.bookedFor ?? null,
			delivery_state: card.delivery.state,
		},
		new_values: {
			due: d.due,
			booked_for: d.bookedFor,
			delivery_state: delivery.delivery_state ?? card.delivery.state,
		},
	});

	if (d.bookedFor && d.bookedFor !== card.delivery.bookedFor) {
		await notifyRoles(
			["sales", "customer_care"],
			{
				eventId: "job_card_delivery_booked",
				title: `Delivery booked for ${number}`,
				body: `${card.client}'s order (${number}) is booked for delivery on ${shortDate(d.bookedFor)}.`,
				href: `/work-orders/${number}`,
				entityId: number,
			},
			actor.id,
		);
	}

	revalidateJobCards(number);
	return { ok: true };
}

// ─── Time ────────────────────────────────────────────────────────────────────

const logSchema = z.object({
	step: stepIndex,
	who: z.string().trim().min(1, "Say who did the work").max(120),
	date: isoDate,
	hours,
	machines: z.array(z.object({ machineId: z.string().min(1), hours })).default([]),
	redoNote: z.string().trim().min(1).max(500).optional(),
	notes: z.string().trim().max(2000).optional(),
	finished: z.boolean(),
});

export type TimeLog = z.input<typeof logSchema>;

export async function logTimeAction(number: string, raw: TimeLog): Promise<ActionResult> {
	if (!(await userWith("work_orders.edit_status")) && !(await userWith("work_orders.work")))
		return fail(NO_ACCESS);
	const parsed = logSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid time log.");
	const d = parsed.data;
	if (d.date > lagosToday()) return fail("Time can't be logged ahead of today.");

	const card = await openCard(number);
	if (typeof card === "string") return fail(card);
	const worker = await workerOn(card);
	if (!worker) return fail(NOT_ASSIGNED);
	const { actor } = worker;
	if (!worker.lead && d.step === DELIVERY_STEP)
		return fail("Deliveries are recorded by the production lead.");

	const supabase = await createClient();
	const machineIds = [...new Set(d.machines.map((m) => m.machineId))];
	if (machineIds.length !== d.machines.length)
		return fail("Each machine can only be listed once.");
	const names = new Map<string, string>();
	if (machineIds.length) {
		const { data, error } = await supabase
			.from("machine_names")
			.select("id, name")
			.in("id", machineIds)
			.eq("is_archived", false)
			.eq("condition", "working");
		if (error) return fail(error.message);
		for (const m of data ?? []) names.set(m.id as string, m.name as string);
		if (names.size !== machineIds.length)
			return fail("One of those machines is out of service or no longer exists.");
	}

	// The production team logs their own time; the lead can log for anyone
	const own = worker.lead ? null : await ownWorkshopName(actor.id, actor.name);
	if (own) d.who = own.name;
	const staff = own
		? { id: own.staffId }
		: (await getWorkshopPeople()).find((p) => p.name === d.who);

	const entryId = crypto.randomUUID();
	const { error } = await supabase.from("job_card_time_entries").insert({
		id: entryId,
		job_card: number,
		step_index: d.step,
		staff_id: staff?.id ?? null,
		who: d.who,
		worked_on: d.date,
		hours: d.hours,
		redo_note: d.redoNote ?? null,
		notes: d.notes ?? "",
		logged_by: actor.id,
	});
	if (error) return fail(error.message);

	if (d.machines.length) {
		const { error: machinesError } = await supabase.from("job_card_time_entry_machines").insert(
			d.machines.map((m) => ({
				entry_id: entryId,
				machine_id: m.machineId,
				hours: m.hours,
			})),
		);
		if (machinesError) {
			await supabase.from("job_card_time_entries").delete().eq("id", entryId);
			return fail(machinesError.message);
		}
	}

	const after = logTime(card, {
		...d,
		machines: d.machines.map((m) => ({ ...m, machine: names.get(m.machineId) ?? "" })),
	});
	const statusError = await saveStatuses(supabase, card, after);
	if (statusError) return fail(statusError);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: d.finished ? "job_card.step_finished" : "job_card.time_logged",
		entity_type: "job_card",
		entity_id: number,
		new_values: {
			step: STEP_NAMES[d.step],
			who: d.who,
			hours: d.hours,
			date: d.date,
			machines: d.machines.length,
			finished: d.finished,
		},
	});

	revalidateJobCards(number);
	return { ok: true };
}

// ─── Redos ───────────────────────────────────────────────────────────────────

const jobCardPhotos = z
	.array(
		z.string().refine((u) => isValidStorageUrl(u, "job-cards"), "Invalid job card photo URL."),
	)
	.max(6)
	.default([]);

const redoSchema = z.object({
	step: z
		.number()
		.int()
		.min(0)
		.max(DELIVERY_STEP - 1),
	reason: z.string().trim().min(1, "Say what's wrong").max(1000),
	hours,
	foundAt: z
		.string()
		.refine(
			(v) => (STEP_NAMES as readonly string[]).includes(v),
			"Pick the step it was found at",
		),
	foundBy: z.string().trim().max(120).optional(),
	date: isoDate,
	photos: jobCardPhotos,
});

export type RedoRecord = z.input<typeof redoSchema>;

/** Work found wrong in the workshop: the step goes back to Redo and later finished steps reopen. */
export async function recordRedoAction(number: string, raw: RedoRecord): Promise<ActionResult> {
	if (!(await userWith("work_orders.edit_status")) && !(await userWith("work_orders.work")))
		return fail(NO_ACCESS);
	const parsed = redoSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid redo.");
	const d = parsed.data;
	if (d.date > lagosToday()) return fail("Redo date cannot be in the future.");

	const card = await openCard(number);
	if (typeof card === "string") return fail(card);
	const worker = await workerOn(card);
	if (!worker) return fail(NOT_ASSIGNED);
	const { actor } = worker;
	const status = card.steps[d.step].status;
	if (status === "todo" || status === "blocked")
		return fail("Only a step that has started can be redone.");

	const foundBy = d.foundBy?.trim() || actor.name;

	const supabase = await createClient();
	const { error } = await supabase.from("job_card_redos").insert({
		job_card: number,
		step_index: d.step,
		reason: d.reason,
		hours: d.hours,
		found_at: d.foundAt,
		found_by: foundBy,
		happened_on: d.date,
		photo_urls: d.photos,
		recorded_by: actor.id,
	});
	if (error) return fail(error.message);

	const statusError = await saveStatuses(supabase, card, sendBack(card, { ...d, foundBy }));
	if (statusError) return fail(statusError);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "job_card.redo",
		entity_type: "job_card",
		entity_id: number,
		new_values: {
			step: STEP_NAMES[d.step],
			found_at: d.foundAt,
			found_by: foundBy,
			reason: d.reason,
			hours: d.hours,
		},
	});

	await notifyRoles(
		["superadmin", "production"],
		{
			eventId: "job_card_redo",
			title: `Redo recorded on ${number}`,
			body: `${STEP_NAMES[d.step]} for ${card.client} sent back for redo (+${d.hours} h est.): ${d.reason}`,
			href: `/work-orders/${number}`,
			entityId: number,
		},
		actor.id,
	);

	revalidateJobCards(number);
	return { ok: true };
}

// ─── Delivery ────────────────────────────────────────────────────────────────

const deliverySchema = z.discriminatedUnion("outcome", [
	z.object({
		outcome: z.literal("accepted"),
		date: isoDate,
		by: z.string().trim().min(1, "Say who delivered it").max(120),
		notes: z.string().trim().max(2000).default(""),
		photos: jobCardPhotos,
	}),
	z.object({
		outcome: z.literal("rejected"),
		date: isoDate,
		by: z.string().trim().min(1, "Say who delivered it").max(120),
		notes: z.string().trim().max(2000).default(""),
		photos: jobCardPhotos,
		what: z.string().trim().min(1, "Say what was rejected").max(300),
		reason: z.string().trim().min(1).max(200),
		backTo: z
			.number()
			.int()
			.min(0)
			.max(DELIVERY_STEP - 1),
	}),
]);

export type DeliveryRecord = z.input<typeof deliverySchema>;

/** Accepted closes the card; rejected sends it back to a step, which reopens with every step after it. */
export async function recordDeliveryAction(
	number: string,
	raw: DeliveryRecord,
): Promise<ActionResult> {
	const actor = await userWith("work_orders.edit_status");
	if (!actor) return fail(NO_ACCESS);
	const parsed = deliverySchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid delivery.");
	const d = parsed.data;
	if (d.date > lagosToday()) return fail("Delivery date cannot be in the future.");

	const card = await openCard(number);
	if (typeof card === "string") return fail(card);
	const after = recordDelivery(card, d);

	const supabase = await createClient();
	if (d.outcome === "accepted") {
		// Unpaid work stays open (it can still go back for fixes) until the invoice is cleared
		const { data: due, error: dueError } = await supabase.rpc("job_card_balance_due", {
			p_number: number,
		});
		if (dueError) return fail(dueError.message);
		const { invoice, balance } = due as { invoice: string | null; balance: number | string };
		if (Number(balance) > 0) {
			return fail(
				`${formatNaira(Number(balance))} is still owed on ${invoice}. The job card stays open until it's paid in full, and can still go back for fixes.`,
			);
		}
	}
	if (d.outcome === "rejected") {
		const event = after.steps[d.backTo].redos.at(-1)!;
		const { error } = await supabase.from("job_card_redos").insert({
			job_card: number,
			step_index: d.backTo,
			reason: d.notes ? `${event.reason} ${d.notes}` : event.reason,
			hours: event.hours,
			found_at: event.foundAt,
			found_by: d.by,
			happened_on: event.date,
			photo_urls: d.photos,
			recorded_by: actor.id,
		});
		if (error) return fail(error.message);
	}

	const { error } = await supabase
		.from("job_cards")
		.update({
			closed: after.closed,
			closed_on: after.closed ? d.date : null,
			delivery_state: after.delivery.state,
			delivery_note: after.delivery.note,
			delivery_photo_urls: after.deliveryPhotos,
			rejected_note: after.rejectedNote ?? null,
		})
		.eq("number", number);
	if (error) return fail(error.message);

	const statusError = await saveStatuses(supabase, card, after);
	if (statusError) return fail(statusError);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: d.outcome === "accepted" ? "job_card.delivered" : "job_card.delivery_rejected",
		entity_type: "job_card",
		entity_id: number,
		new_values:
			d.outcome === "accepted"
				? { date: d.date, by: d.by, notes: d.notes || undefined }
				: {
						date: d.date,
						by: d.by,
						what: d.what,
						reason: d.reason,
						back_to: STEP_NAMES[d.backTo],
						notes: d.notes || undefined,
					},
	});

	if (d.outcome === "accepted") {
		await notifyRoles(
			["accounting", "sales", "customer_care", "superadmin"],
			{
				eventId: "job_card_delivered",
				title: `Job card ${number} delivered`,
				body: `${card.client}'s order (${number}) was accepted on ${shortDate(d.date)} (delivered by ${d.by}).`,
				href: `/work-orders/${number}`,
				entityId: number,
			},
			actor.id,
		);
	} else {
		await notifyRoles(
			["superadmin", "production", "sales", "customer_care"],
			{
				eventId: "job_card_delivery_rejected",
				title: `Delivery rejected on ${number}`,
				body: `${d.what} for ${card.client} was rejected (${d.reason.toLowerCase()}) and sent back to ${STEP_NAMES[d.backTo].toLowerCase()}.`,
				href: `/work-orders/${number}`,
				entityId: number,
			},
			actor.id,
		);
	}

	revalidateJobCards(number);
	return { ok: true };
}

// ─── Parts ───────────────────────────────────────────────────────────────────

const addPartSchema = z.object({
	sku: z.string().trim().min(1, "Pick a part"),
	qty: z.number().positive("Quantity must be more than 0").max(1_000_000),
});

export type AddJobCardPart = z.input<typeof addPartSchema>;

/** Adds a part to an open job card's picking list and reserves whatever is free in stock. */
export async function addJobCardPartAction(
	number: string,
	raw: AddJobCardPart,
): Promise<ActionResult<{ short: boolean }>> {
	const actor = await userWith("work_orders.edit_status");
	if (!actor) return fail(NO_ACCESS);
	const parsed = addPartSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid part.");
	const d = parsed.data;

	const card = await openCard(number);
	if (typeof card === "string") return fail(card);
	if (card.parts.some((p) => p.sku === d.sku)) {
		return fail("That part is already on this job card's picking list.");
	}

	const supabase = await createClient();
	const { data: part, error: partErr } = await supabase
		.from("parts")
		.select("sku, name")
		.eq("sku", d.sku)
		.eq("is_archived", false)
		.maybeSingle();
	if (partErr) return fail(partErr.message);
	if (!part) return fail("That part is archived or no longer exists in inventory.");

	const { error: insertErr } = await supabase.from("job_card_parts").insert({
		job_card: number,
		sku: d.sku,
		qty: d.qty,
		reserved: 0,
		picked: false,
	});
	if (insertErr) return fail(insertErr.message);

	const { data: shortData, error: reserveErr } = await supabase.rpc("reserve_job_card_parts", {
		p_number: number,
	});
	if (reserveErr) return fail(reserveErr.message);

	const short = Boolean(shortData);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "job_card.part_added",
		entity_type: "job_card",
		entity_id: number,
		new_values: { sku: d.sku, name: part.name, qty: d.qty, short },
	});

	if (short) {
		await notifyRoles(
			["procurement"],
			{
				eventId: "job_card_parts_short",
				title: `Short part added on ${number}`,
				body: `${part.name} (${d.qty}) was added to ${card.client}'s job card (${number}) and needs ordering.`,
				href: `/work-orders/${number}`,
				entityId: number,
			},
			actor.id,
		);
	}

	revalidateJobCards(number);
	return { ok: true, data: { short } };
}

/** Holds whatever is now free in stock for the card's short parts. */
export async function reservePartsAction(
	number: string,
): Promise<ActionResult<{ short: boolean }>> {
	const actor = await userWith("work_orders.edit_status");
	if (!actor) return fail(NO_ACCESS);
	const card = await openCard(number);
	if (typeof card === "string") return fail(card);
	const supabase = await createClient();
	const { data, error } = await supabase.rpc("reserve_job_card_parts", { p_number: number });
	if (error) return fail(error.message);

	const short = Boolean(data);
	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "job_card.parts_reserved",
		entity_type: "job_card",
		entity_id: number,
		new_values: { short },
	});

	revalidateJobCards(number);
	return { ok: true, data: { short } };
}

/** Takes a reserved part out of stock: it's been picked for the workshop. */
export async function pickPartAction(number: string, sku: string): Promise<ActionResult> {
	if (!(await userWith("work_orders.edit_status")) && !(await userWith("work_orders.work")))
		return fail(NO_ACCESS);
	if (typeof sku !== "string" || !sku.trim() || sku.length > 100)
		return fail("Invalid part SKU.");
	if (typeof number !== "string" || !number.trim()) return fail("Invalid job card.");
	const card = await openCard(number);
	if (typeof card === "string") return fail(card);
	const worker = await workerOn(card);
	if (!worker) return fail(NOT_ASSIGNED);
	const { actor } = worker;
	const supabase = await createClient();
	const { error } = await supabase.rpc("pick_job_card_part", { p_number: number, p_sku: sku });
	if (error) return fail(error.message);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "job_card.part_picked",
		entity_type: "job_card",
		entity_id: number,
		new_values: { sku },
	});

	revalidateJobCards(number);
	return { ok: true };
}

// ─── Assignment ──────────────────────────────────────────────────────────────

const assignSchema = z.array(z.string().uuid()).max(30, "That's too many people for one job card.");

/** The production lead sets who on the production team works on a job card. */
export async function assignJobCardAction(
	number: string,
	rawUserIds: string[],
): Promise<ActionResult> {
	const actor = await userWith("work_orders.edit_status");
	if (!actor) return fail(NO_ACCESS);
	const parsed = assignSchema.safeParse(rawUserIds);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid people.");
	const wanted = new Set(parsed.data);

	const card = await openCard(number);
	if (typeof card === "string") return fail(card);

	const team = await getAssignablePeople();
	const teamIds = new Set(team.map((p) => p.id));
	if ([...wanted].some((id) => !teamIds.has(id)))
		return fail("Only active production team members can be assigned.");

	const current = new Set(card.assignees.map((a) => a.id));
	const added = [...wanted].filter((id) => !current.has(id));
	const removed = [...current].filter((id) => !wanted.has(id));
	if (added.length === 0 && removed.length === 0) return { ok: true };

	const supabase = await createClient();
	if (removed.length) {
		const { error } = await supabase
			.from("job_card_assignees")
			.delete()
			.eq("job_card", number)
			.in("user_id", removed);
		if (error) return fail(error.message);
	}
	if (added.length) {
		const { error } = await supabase
			.from("job_card_assignees")
			.insert(added.map((id) => ({ job_card: number, user_id: id, assigned_by: actor.id })));
		if (error) return fail(error.message);
	}

	const nameOf = new Map(team.map((p) => [p.id, p.name]));
	await Promise.all([
		supabase.from("audit_logs").insert({
			actor_id: actor.id,
			action: "job_card.assigned",
			entity_type: "job_card",
			entity_id: number,
			old_values: { assignees: card.assignees.map((a) => a.name) },
			new_values: { assignees: [...wanted].map((id) => nameOf.get(id) ?? id) },
		}),
		...added.map((id) =>
			notifyUser({
				userId: id,
				eventId: "job_card_assigned",
				title: `You're on job card ${number}`,
				body: `${actor.name} assigned you to ${card.client}: ${card.items}. Due ${shortDate(card.due)}.`,
				href: `/work-orders/${number}`,
				entityType: "job_card",
				entityId: number,
			}),
		),
	]);

	revalidateJobCards(number);
	return { ok: true };
}
