"use server";

import { lagosNow, lagosToday } from "@/lib/lagosTime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { formatSender, sendEmail } from "@/lib/email/mailer";
import { purchaseOrderSupplierEmail } from "@/lib/email/templates";
import { notifyUser } from "@/lib/notifications";
import { getProfileSettings } from "@/lib/profileSettings";
import {
	deliverToOptions,
	money,
	poDate,
	poNumber,
	unitQty,
	type POStatus,
} from "@/lib/purchaseOrders";
import { isOwnerAppRole, type AppRole } from "@/lib/roles";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const NO_ACCESS = "You don't have permission to change purchase orders.";
const MAX_MONEY = 1_000_000_000_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid date.");

const lineSchema = z.object({
	sku: z.string().trim().min(1),
	name: z.string().trim().min(1),
	unit: z.string().trim().min(1),
	ordered: z.number().positive("Quantities must be more than 0").max(1_000_000),
	unitCost: z.number().nonnegative("Unit cost cannot be negative").max(MAX_MONEY),
});

const orderSchema = z.object({
	supplierId: z.string().trim().min(1, "Pick a supplier"),
	lines: z
		.array(lineSchema)
		.min(1, "Add at least one part")
		.max(200, "Too many lines on one order"),
	/** Save as a draft, or send now (goes to approval when over the limit). */
	send: z.boolean(),
	/** When sending directly to the supplier, also email them (CCing Accounting). */
	sendEmail: z.boolean().default(false),
	expected: isoDate.nullable().default(null),
	jobCard: z.string().trim().nullable().default(null),
	client: z.string().trim().nullable().default(null),
	deliverTo: z.string().trim().default(""),
	paymentTerms: z.string().trim().default(""),
	note: z.string().trim().max(2000, "Note is too long").default(""),
});

const updateDraftSchema = z.object({
	lines: z
		.array(lineSchema)
		.min(1, "Add at least one part")
		.max(200, "Too many lines on one order"),
	expected: isoDate.nullable().default(null),
	deliverTo: z.string().trim().min(1, "Pick where it goes"),
	paymentTerms: z.string().trim().min(1, "Pick the payment terms"),
	note: z.string().trim().max(2000, "Note is too long").default(""),
});

export type NewPurchaseOrder = z.input<typeof orderSchema>;
export type UpdateDraftPurchaseOrder = z.input<typeof updateDraftSchema>;
export type CreatedOrder = {
	number: string;
	status: POStatus;
	emailSent?: boolean;
	emailError?: string;
};

function revalidateOrders() {
	revalidatePath("/purchase-orders", "layout");
	revalidatePath("/inventory");
	revalidatePath("/suppliers", "layout");
	revalidatePath("/finance");
	revalidatePath("/work-orders", "layout");
	revalidatePath("/");
}

const totalOf = (lines: { ordered: number; unitCost: number }[]) =>
	lines.reduce((sum, l) => sum + l.ordered * l.unitCost, 0);

async function activeUsersByRoles(roles: AppRole[]): Promise<{ id: string; email: string }[]> {
	if (!hasAdminClient() || roles.length === 0) return [];
	const admin = createAdminClient();
	const { data: roleRows } = await admin.from("user_roles").select("user_id").in("role", roles);
	const ids = [...new Set((roleRows ?? []).map((r) => r.user_id as string))];
	if (ids.length === 0) return [];
	const { data: profiles } = await admin
		.from("profiles")
		.select("id, email")
		.in("id", ids)
		.eq("is_active", true);
	return (profiles ?? []).map((p) => ({
		id: p.id as string,
		email: String(p.email ?? "").trim(),
	}));
}

async function emailSupplierOrder({
	actorEmail,
	poNumber: number,
	supplier,
	lines,
	expected,
	deliverTo,
	paymentTerms,
	note,
}: {
	actorEmail: string;
	poNumber: string;
	supplier: { business: string; contact: string; email: string };
	lines: { sku: string; name: string; unit: string; ordered: number; unitCost: number }[];
	expected: string | null;
	deliverTo: string;
	paymentTerms: string;
	note: string;
}): Promise<{ emailSent: boolean; emailError?: string }> {
	const to = supplier.email.trim();
	if (!to || !z.email().safeParse(to).success) {
		return { emailSent: false, emailError: `${supplier.business} has no valid email on file.` };
	}

	const [company, profile, accountingUsers] = await Promise.all([
		getCompanyConfig(),
		getProfileSettings(),
		activeUsersByRoles(["accounting"]),
	]);

	const cc = accountingUsers
		.map((u) => u.email)
		.filter((e) => e && z.email().safeParse(e).success && e.toLowerCase() !== to.toLowerCase());

	const res = await sendEmail(
		purchaseOrderSupplierEmail({
			to,
			from: formatSender(company.sending.senderName, company.sending.fromEmail),
			replyTo: actorEmail,
			cc,
			poNumber: number,
			supplierName: supplier.business,
			contactName: supplier.contact,
			expectedLabel: expected ? poDate(expected) : undefined,
			deliverTo,
			paymentTerms,
			note,
			lines: lines.map((l) => ({
				sku: l.sku,
				name: l.name,
				qtyLabel: unitQty(l.ordered, l.unit),
				unitCostFormatted: money(l.unitCost),
				totalFormatted: money(l.ordered * l.unitCost),
			})),
			totalFormatted: money(totalOf(lines)),
			company: company.details,
			signature: profile.emailSignature,
		}),
	);

	if (!res.ok) {
		return { emailSent: false, emailError: res.message };
	}
	return { emailSent: true };
}

async function notifyApprovers(
	poNumber: string,
	supplierName: string,
	total: number,
	actorId: string,
	actorName: string,
) {
	const owners = await activeUsersByRoles(["md", "gm"]);
	await Promise.all(
		owners
			.filter((o) => o.id !== actorId)
			.map((o) =>
				notifyUser({
					userId: o.id,
					eventId: "po_approval_needed",
					title: `${poNumber} needs approval (${money(total)})`,
					body: `${actorName} raised a purchase order to ${supplierName} above the approval limit.`,
					href: "/purchase-orders",
					entityType: "purchase_order",
					entityId: poNumber,
					dedupeKey: `po_approval:${poNumber}`,
				}),
			),
	);
}

async function notifyAccountingSent(
	poNumber: string,
	supplierName: string,
	total: number,
	actorId: string,
	actorName: string,
) {
	const accounting = await activeUsersByRoles(["accounting"]);
	await Promise.all(
		accounting
			.filter((u) => u.id !== actorId)
			.map((u) =>
				notifyUser({
					userId: u.id,
					eventId: "po_sent",
					title: `Purchase order ${poNumber} sent (${money(total)})`,
					body: `${actorName} sent ${poNumber} to ${supplierName}.`,
					href: "/purchase-orders",
					entityType: "purchase_order",
					entityId: poNumber,
					dedupeKey: `po_sent:${poNumber}`,
				}),
			),
	);
}

export async function createPurchaseOrdersAction(
	raw: NewPurchaseOrder[],
): Promise<ActionResult<CreatedOrder[]>> {
	const actor = await userWith("purchase_orders.edit");
	if (!actor) return fail(NO_ACCESS);
	const parsed = z.array(orderSchema).min(1).max(50).safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid order.");

	const supabase = await createClient();
	const supplierIds = [...new Set(parsed.data.map((o) => o.supplierId))];
	const skus = [...new Set(parsed.data.flatMap((o) => o.lines.map((l) => l.sku)))];

	const [
		{ data: existing, error: readError },
		{ data: suppliers, error: supError },
		{ data: parts, error: partError },
		settings,
	] = await Promise.all([
		supabase.from("purchase_orders").select("number"),
		supabase
			.from("suppliers")
			.select("id, business, contact, email")
			.in("id", supplierIds)
			.eq("is_active", true),
		supabase.from("parts").select("sku").in("sku", skus),
		getCompanyConfig(),
	]);

	if (readError) return fail(readError.message);
	if (supError) return fail(supError.message);
	if (partError) return fail(partError.message);

	const supplierMap = new Map(
		(suppliers ?? []).map((s) => [
			s.id as string,
			{
				business: s.business as string,
				contact: (s.contact as string) ?? "",
				email: (s.email as string) ?? "",
			},
		]),
	);
	const validSkus = new Set((parts ?? []).map((p) => p.sku as string));

	for (const order of parsed.data) {
		if (!supplierMap.has(order.supplierId)) {
			return fail("One of the selected suppliers could not be found or is inactive.");
		}
		const seenSkus = new Set<string>();
		for (const line of order.lines) {
			if (!validSkus.has(line.sku)) {
				return fail(`Part ${line.sku} does not exist in inventory.`);
			}
			if (seenSkus.has(line.sku)) {
				return fail(`Part ${line.sku} is listed more than once on the same order.`);
			}
			seenSkus.add(line.sku);
		}
	}

	const taken = new Set((existing ?? []).map((po) => po.number as string));
	const defaultDeliverTo = deliverToOptions(settings.addresses)[0];
	const created: CreatedOrder[] = [];

	for (const order of parsed.data) {
		const normalizedLines = order.lines.map((l) => ({
			...l,
			ordered: round2(l.ordered),
			unitCost: round2(l.unitCost),
		}));
		const total = totalOf(normalizedLines);
		const deliverTo = order.deliverTo || defaultDeliverTo;

		// The next free number; 23505 means someone took it at the same moment, so try the next
		let number = "";
		let error: { code?: string; message: string } | null = null;
		for (let attempt = 0; attempt < 5; attempt++) {
			number = poNumber(taken, lagosNow(), settings.numbering.purchaseOrder);
			taken.add(number);
			({ error } = await supabase.from("purchase_orders").insert({
				number,
				raised_by: actor.name,
				raised_by_id: actor.id,
				supplier_id: order.supplierId,
				// Always a draft first; submit_purchase_order sends it once its lines are in
				status: "draft",
				expected: order.expected,
				job_card: order.jobCard || null,
				client: order.client || null,
				deliver_to: deliverTo,
				payment_terms: order.paymentTerms,
				note: order.note,
			}));
			if (error?.code !== "23505") break;
		}
		if (error) {
			return fail(
				error.code === "23505"
					? "Couldn't get a free purchase order number. Try again."
					: error.message,
			);
		}

		const { error: linesError } = await supabase.from("purchase_order_lines").insert(
			normalizedLines.map((l) => ({
				po_number: number,
				sku: l.sku,
				name: l.name,
				unit: l.unit,
				ordered: l.ordered,
				unit_cost: l.unitCost,
			})),
		);
		if (linesError) {
			await supabase.from("purchase_orders").delete().eq("number", number);
			return fail(linesError.message);
		}

		// Sending decides "sent" or "needs approval" in the database, from the saved lines
		let status: POStatus = "draft";
		if (order.send) {
			const { data: submitted, error: submitError } = await supabase.rpc(
				"submit_purchase_order",
				{ p_number: number, p_expected: order.expected },
			);
			if (submitError) {
				revalidateOrders();
				return fail(
					`${number} was saved as a draft but couldn't be sent: ${submitError.message}`,
				);
			}
			status = (submitted as { status: POStatus }).status;
		}

		const { error: auditError } = await supabase.from("audit_logs").insert({
			actor_id: actor.id,
			action: "purchase_order.created",
			entity_type: "purchase_order",
			entity_id: number,
			new_values: {
				supplier_id: order.supplierId,
				status,
				total,
				line_count: normalizedLines.length,
				job_card: order.jobCard || null,
			},
		});
		if (auditError) {
			console.error("Failed to log PO creation:", auditError.message);
		}

		const supplier = supplierMap.get(order.supplierId)!;
		let emailSent: boolean | undefined;
		let emailError: string | undefined;

		if (status === "approval") {
			await notifyApprovers(number, supplier.business, total, actor.id, actor.name);
		} else if (status === "sent") {
			if (order.sendEmail) {
				const emailRes = await emailSupplierOrder({
					actorEmail: actor.email,
					poNumber: number,
					supplier,
					lines: normalizedLines,
					expected: order.expected,
					deliverTo,
					paymentTerms: order.paymentTerms,
					note: order.note,
				});
				emailSent = emailRes.emailSent;
				emailError = emailRes.emailError;
			}
			await notifyAccountingSent(number, supplier.business, total, actor.id, actor.name);
		}

		created.push({ number, status, emailSent, emailError });
	}

	revalidateOrders();
	return { ok: true, data: created };
}

/** Updates a draft purchase order's lines and delivery terms before it is sent. */
export async function updateDraftPurchaseOrderAction(
	rawNumber: string,
	raw: UpdateDraftPurchaseOrder,
): Promise<ActionResult> {
	const actor = await userWith("purchase_orders.edit");
	if (!actor) return fail(NO_ACCESS);
	const numParsed = z.string().trim().min(1).max(64).safeParse(rawNumber);
	if (!numParsed.success) return fail("Invalid purchase order number.");
	const number = numParsed.data;

	const parsed = updateDraftSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid order details.");

	const skus = parsed.data.lines.map((l) => l.sku);
	if (new Set(skus).size !== skus.length)
		return fail("Each part can only appear once on an order.");

	const supabase = await createClient();
	const { data: po, error: poError } = await supabase
		.from("purchase_orders")
		.select("number, status, expected, deliver_to, payment_terms, note")
		.eq("number", number)
		.maybeSingle();

	if (poError) return fail(poError.message);
	if (!po) return fail("Purchase order not found.");
	if (po.status !== "draft") return fail("Only draft purchase orders can be edited.");

	const { data: knownParts, error: partsError } = await supabase
		.from("parts")
		.select("sku")
		.in("sku", skus);
	if (partsError) return fail(partsError.message);
	if ((knownParts ?? []).length !== skus.length) {
		return fail("One of the parts on this order isn't in inventory.");
	}

	const normalizedLines = parsed.data.lines.map((l) => ({
		...l,
		ordered: round2(l.ordered),
		unitCost: round2(l.unitCost),
	}));

	const { data: updatedPo, error: updateError } = await supabase
		.from("purchase_orders")
		.update({
			expected: parsed.data.expected,
			deliver_to: parsed.data.deliverTo,
			payment_terms: parsed.data.paymentTerms,
			note: parsed.data.note,
		})
		.eq("number", number)
		.eq("status", "draft")
		.select("number");

	if (updateError) return fail(updateError.message);
	if (!updatedPo?.length) return fail("This order is no longer a draft. Refresh and try again.");

	// Update existing lines and delete any removed lines on this draft
	const keepSkus = normalizedLines.map((l) => l.sku);
	const { data: currentLines, error: readLinesError } = await supabase
		.from("purchase_order_lines")
		.select("sku")
		.eq("po_number", number);
	if (readLinesError) return fail(readLinesError.message);

	const removedSkus = (currentLines ?? [])
		.map((l) => l.sku as string)
		.filter((sku) => !keepSkus.includes(sku));

	if (removedSkus.length > 0) {
		const { error: delLinesError } = await supabase
			.from("purchase_order_lines")
			.delete()
			.eq("po_number", number)
			.in("sku", removedSkus);
		if (delLinesError) return fail(delLinesError.message);
	}

	const { error: upsertError } = await supabase.from("purchase_order_lines").upsert(
		normalizedLines.map((l) => ({
			po_number: number,
			sku: l.sku,
			name: l.name,
			unit: l.unit,
			ordered: l.ordered,
			unit_cost: l.unitCost,
		})),
		{ onConflict: "po_number,sku" },
	);
	if (upsertError) return fail(upsertError.message);

	const { error: auditError } = await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "purchase_order.updated",
		entity_type: "purchase_order",
		entity_id: number,
		old_values: {
			expected: po.expected,
			deliver_to: po.deliver_to,
			payment_terms: po.payment_terms,
			note: po.note,
		},
		new_values: {
			expected: parsed.data.expected,
			deliver_to: parsed.data.deliverTo,
			payment_terms: parsed.data.paymentTerms,
			note: parsed.data.note,
			total: totalOf(normalizedLines),
		},
	});
	if (auditError) {
		console.error("Failed to log PO update:", auditError.message);
	}

	revalidateOrders();
	return { ok: true };
}

/** Sends a draft: straight to the supplier, or to MD/GM first when it's over the approval limit. */
export async function sendPurchaseOrderAction(
	number: string,
	expected: string,
	options?: { sendEmail?: boolean },
): Promise<ActionResult<{ status: POStatus; emailSent?: boolean; emailError?: string }>> {
	const actor = await userWith("purchase_orders.edit");
	if (!actor) return fail(NO_ACCESS);

	const parsedDate = isoDate.safeParse(expected);
	if (!parsedDate.success) return fail("Pick a valid expected delivery date.");

	const supabase = await createClient();

	// Locks the draft, totals its saved lines and picks "sent" or "approval" in one
	// step, so lines can't change between the check and the send.
	const { data: submitted, error: submitError } = await supabase.rpc("submit_purchase_order", {
		p_number: number,
		p_expected: parsedDate.data,
	});
	if (submitError) return fail(submitError.message);
	const { status, total: rawTotal } = submitted as { status: POStatus; total: number | string };
	const total = Number(rawTotal);

	// What was sent: the lines are frozen now that the order isn't a draft
	const { data: po, error: readError } = await supabase
		.from("purchase_orders")
		.select(
			"number, status, deliver_to, payment_terms, note, suppliers(business, contact, email), purchase_order_lines(sku, name, unit, ordered, unit_cost)",
		)
		.eq("number", number)
		.maybeSingle();
	if (readError) return fail(readError.message);
	if (!po) return fail("Purchase order not found.");

	const rawLines = (po.purchase_order_lines ?? []) as {
		sku: string;
		name: string;
		unit: string;
		ordered: number | string;
		unit_cost: number | string;
	}[];
	const lines = rawLines.map((l) => ({
		sku: l.sku,
		name: l.name,
		unit: l.unit,
		ordered: Number(l.ordered),
		unitCost: Number(l.unit_cost),
	}));

	const { error: auditError } = await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: status === "approval" ? "purchase_order.approval_requested" : "purchase_order.sent",
		entity_type: "purchase_order",
		entity_id: number,
		new_values: { status, expected: parsedDate.data, total },
	});
	if (auditError) {
		console.error("Failed to log PO send:", auditError.message);
	}

	const supplierRow = po.suppliers as unknown as {
		business: string;
		contact: string;
		email: string;
	} | null;
	const supplierName = supplierRow?.business ?? "the supplier";
	let emailSent: boolean | undefined;
	let emailError: string | undefined;

	if (status === "approval") {
		await notifyApprovers(number, supplierName, total, actor.id, actor.name);
	} else {
		if (options?.sendEmail && supplierRow) {
			const emailRes = await emailSupplierOrder({
				actorEmail: actor.email,
				poNumber: number,
				supplier: supplierRow,
				lines,
				expected: parsedDate.data,
				deliverTo: (po.deliver_to as string) ?? "",
				paymentTerms: (po.payment_terms as string) ?? "",
				note: (po.note as string) ?? "",
			});
			emailSent = emailRes.emailSent;
			emailError = emailRes.emailError;
		}
		await notifyAccountingSent(number, supplierName, total, actor.id, actor.name);
	}

	revalidateOrders();
	return { ok: true, data: { status, emailSent, emailError } };
}

/** MD or GM approves an order waiting for approval; it's then sent. */
export async function approvePurchaseOrderAction(
	number: string,
	expected: string,
	options?: { sendEmail?: boolean },
): Promise<ActionResult<{ emailSent?: boolean; emailError?: string }>> {
	const actor = await userWith("purchase_orders.edit");
	if (!actor || !isOwnerAppRole(actor.roleKey)) {
		return fail("Only the MD or GM can approve purchase orders.");
	}

	const parsedDate = isoDate.safeParse(expected);
	if (!parsedDate.success) return fail("Pick a valid expected delivery date.");

	const supabase = await createClient();
	const { data: po, error: readError } = await supabase
		.from("purchase_orders")
		.select(
			"number, status, raised_by_id, deliver_to, payment_terms, note, suppliers(business, contact, email), purchase_order_lines(sku, name, unit, ordered, unit_cost)",
		)
		.eq("number", number)
		.maybeSingle();

	if (readError) return fail(readError.message);
	if (!po || po.status !== "approval") {
		return fail("That purchase order is no longer waiting for approval.");
	}

	const { data: updated, error } = await supabase
		.from("purchase_orders")
		.update({ status: "sent", expected: parsedDate.data, approved_by: actor.id })
		.eq("number", number)
		.eq("status", "approval")
		.select("number");
	if (error) return fail(error.message);
	if (!updated?.length) return fail("That purchase order is no longer waiting for approval.");

	const lines = (
		(po.purchase_order_lines ?? []) as {
			sku: string;
			name: string;
			unit: string;
			ordered: number | string;
			unit_cost: number | string;
		}[]
	).map((l) => ({
		sku: l.sku,
		name: l.name,
		unit: l.unit,
		ordered: Number(l.ordered),
		unitCost: Number(l.unit_cost),
	}));
	const total = totalOf(lines);

	const { error: auditError } = await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "purchase_order.approved",
		entity_type: "purchase_order",
		entity_id: number,
		new_values: { expected: parsedDate.data, total },
	});
	if (auditError) {
		console.error("Failed to log PO approval:", auditError.message);
	}

	const supplierRow = po.suppliers as unknown as {
		business: string;
		contact: string;
		email: string;
	} | null;
	const supplierName = supplierRow?.business ?? "the supplier";
	let emailSent: boolean | undefined;
	let emailError: string | undefined;

	if (options?.sendEmail && supplierRow) {
		const emailRes = await emailSupplierOrder({
			actorEmail: actor.email,
			poNumber: number,
			supplier: supplierRow,
			lines,
			expected: parsedDate.data,
			deliverTo: (po.deliver_to as string) ?? "",
			paymentTerms: (po.payment_terms as string) ?? "",
			note: (po.note as string) ?? "",
		});
		emailSent = emailRes.emailSent;
		emailError = emailRes.emailError;
	}

	const raisedById = po.raised_by_id as string | null;
	if (raisedById && raisedById !== actor.id) {
		await notifyUser({
			userId: raisedById,
			eventId: "po_approved",
			title: `${number} approved`,
			body: `${actor.name} approved purchase order ${number} to ${supplierName} (${money(total)}).`,
			href: "/purchase-orders",
			entityType: "purchase_order",
			entityId: number,
			dedupeKey: `po_approved:${number}`,
		});
	}
	await notifyAccountingSent(number, supplierName, total, actor.id, actor.name);

	revalidateOrders();
	return { ok: true, data: { emailSent, emailError } };
}

/** MD or GM returns an approval-pending order back to draft so Procurement can edit or delete it. */
export async function returnPurchaseOrderToDraftAction(
	number: string,
	reason?: string,
): Promise<ActionResult> {
	const actor = await userWith("purchase_orders.edit");
	if (!actor || !isOwnerAppRole(actor.roleKey)) {
		return fail("Only the MD or GM can return purchase orders to draft.");
	}

	const supabase = await createClient();
	const { data: po, error: readError } = await supabase
		.from("purchase_orders")
		.select("number, status, raised_by_id, suppliers(business)")
		.eq("number", number)
		.maybeSingle();

	if (readError) return fail(readError.message);
	if (!po || po.status !== "approval") {
		return fail("That purchase order is no longer waiting for approval.");
	}

	const { data: updated, error } = await supabase
		.from("purchase_orders")
		.update({ status: "draft", approval_requested_at: null })
		.eq("number", number)
		.eq("status", "approval")
		.select("number");
	if (error) return fail(error.message);
	if (!updated?.length) return fail("That purchase order is no longer waiting for approval.");

	const cleanReason = reason?.trim() || "";
	const { error: auditError } = await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "purchase_order.returned_to_draft",
		entity_type: "purchase_order",
		entity_id: number,
		new_values: cleanReason ? { reason: cleanReason } : null,
	});
	if (auditError) {
		console.error("Failed to log PO return:", auditError.message);
	}

	const raisedById = po.raised_by_id as string | null;
	const supplierRow = po.suppliers as unknown as { business: string } | null;
	if (raisedById && raisedById !== actor.id) {
		await notifyUser({
			userId: raisedById,
			eventId: "po_returned",
			title: `${number} returned to draft`,
			body: cleanReason
				? `${actor.name} returned ${number} (${supplierRow?.business ?? "supplier"}) to draft: ${cleanReason}`
				: `${actor.name} returned ${number} (${supplierRow?.business ?? "supplier"}) to draft for changes.`,
			href: "/purchase-orders",
			entityType: "purchase_order",
			entityId: number,
		});
	}

	revalidateOrders();
	return { ok: true };
}

const deliverySchema = z
	.object({
		received: z.record(z.string(), z.number().nonnegative().max(1_000_000)),
		date: isoDate.refine((d) => d <= lagosToday(), "Delivery date cannot be in the future."),
		quality: z.enum(["As ordered", "Minor issues", "Rejected some"]),
	})
	.refine(
		(v) => Object.values(v.received).some((qty) => qty > 0),
		"Enter at least one received quantity greater than zero.",
	);

/** Records what arrived, adds it to stock (and reserves for a linked job card), and updates status. */
export async function recordDeliveryAction(
	number: string,
	raw: z.input<typeof deliverySchema>,
): Promise<ActionResult<{ status: POStatus }>> {
	const actor = await userWith("purchase_orders.edit");
	if (!actor) return fail(NO_ACCESS);
	const parsed = deliverySchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid delivery.");

	const normalizedReceived = Object.fromEntries(
		Object.entries(parsed.data.received).map(([sku, qty]) => [sku, round2(qty)]),
	);

	const supabase = await createClient();
	const { data, error } = await supabase.rpc("record_po_delivery", {
		p_number: number,
		p_received: normalizedReceived,
		p_delivered_on: parsed.data.date,
		p_quality: parsed.data.quality,
	});
	if (error) return fail(error.message);

	const nextStatus = data as POStatus;
	const { error: auditError } = await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "purchase_order.delivery_recorded",
		entity_type: "purchase_order",
		entity_id: number,
		new_values: {
			status: nextStatus,
			delivered_on: parsed.data.date,
			quality: parsed.data.quality,
			received: normalizedReceived,
		},
	});
	if (auditError) {
		console.error("Failed to log PO delivery:", auditError.message);
	}

	const accounting = await activeUsersByRoles(["accounting"]);
	await Promise.all(
		accounting
			.filter((u) => u.id !== actor.id)
			.map((u) =>
				notifyUser({
					userId: u.id,
					eventId: "po_delivery_recorded",
					title: `${number} ${nextStatus === "received" ? "fully received" : "part received"}`,
					body: `${actor.name} recorded a delivery on ${number} (${parsed.data.quality.toLowerCase()}).`,
					href: "/purchase-orders",
					entityType: "purchase_order",
					entityId: number,
				}),
			),
	);

	revalidateOrders();
	return { ok: true, data: { status: nextStatus } };
}

export async function deleteDraftPurchaseOrderAction(number: string): Promise<ActionResult> {
	const actor = await userWith("purchase_orders.edit");
	if (!actor) return fail(NO_ACCESS);

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("purchase_orders")
		.delete()
		.eq("number", number)
		.eq("status", "draft")
		.select("number");
	if (error) return fail(error.message);
	if (!data?.length) return fail("Only draft orders can be deleted.");

	const { error: auditError } = await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "purchase_order.deleted",
		entity_type: "purchase_order",
		entity_id: number,
	});
	if (auditError) {
		console.error("Failed to log PO delete:", auditError.message);
	}

	revalidateOrders();
	return { ok: true };
}
