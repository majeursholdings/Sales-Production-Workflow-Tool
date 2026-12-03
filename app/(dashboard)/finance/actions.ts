"use server";

import dayjs from "dayjs";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { CATEGORY_LABELS, RECORDABLE_CATEGORIES, naira, type FinanceCategory } from "@/lib/finance";
import { notifyUser } from "@/lib/notifications";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const MAX_MONEY = 1_000_000_000_000;
const uuidSchema = z.string().uuid("Invalid expense ID.");

const expenseSchema = z.object({
	date: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date it was paid.")
		.refine((d) => !dayjs(d).isAfter(dayjs(), "day"), "The date can't be in the future."),
	category: z
		.string()
		.refine(
			(c): c is FinanceCategory => RECORDABLE_CATEGORIES.includes(c as FinanceCategory),
			"Pick a category. Materials come from purchase orders and maintenance from Machines.",
		),
	amount: z
		.number()
		.positive("Enter an amount greater than ₦0.")
		.max(MAX_MONEY, "Amount is too large."),
	paidTo: z.string().trim().min(1, "Enter who was paid.").max(120, "Name is too long."),
	method: z.enum(["transfer", "cash", "pos"]),
	reference: z.string().trim().max(120, "Reference is too long.").default(""),
	note: z.string().trim().max(1000, "Note is too long.").default(""),
});

export type NewExpense = z.input<typeof expenseSchema>;

function revalidateFinance() {
	revalidatePath("/finance");
	revalidatePath("/");
}

async function notifyOwners(
	payload: { eventId: string; title: string; body: string; entityId: string },
	excludeUserId: string,
) {
	if (!hasAdminClient()) return;
	try {
		const admin = createAdminClient();
		const { data } = await admin
			.from("profiles")
			.select("id")
			.in("role", ["md", "gm"])
			.eq("is_active", true);
		const recipients = (data ?? [])
			.map((row) => row.id as string)
			.filter((id) => id !== excludeUserId);
		await Promise.all(
			recipients.map((userId) =>
				notifyUser({
					userId,
					eventId: payload.eventId,
					title: payload.title,
					body: payload.body,
					href: "/finance",
					entityType: "expense",
					entityId: payload.entityId,
				}),
			),
		);
	} catch (err) {
		console.error("Failed to notify owners for finance event", err);
	}
}

/** Records a running cost (wages, rent, power, delivery, outsourced work, other). */
export async function recordExpenseAction(raw: NewExpense): Promise<ActionResult> {
	const actor = await userWith("costs.view_full");
	if (!actor) return fail("You don't have permission to record expenses.");
	const parsed = expenseSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid expense.");
	const e = parsed.data;

	const reference =
		e.reference || `MAJ-EXP-${dayjs(e.date).format("YYYYMMDD")}-${dayjs().format("HHmm")}`;

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("expenses")
		.insert({
			paid_on: e.date,
			category: e.category,
			amount: e.amount,
			paid_to: e.paidTo,
			method: e.method,
			reference,
			note: e.note,
			recorded_by: actor.id,
			recorded_by_name: actor.name,
		})
		.select("id")
		.single();
	if (error) return fail(error.message);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "expense.recorded",
		entity_type: "expense",
		entity_id: data.id as string,
		new_values: { ...e, reference },
	});

	revalidateFinance();
	return { ok: true };
}

/** Edits a manually recorded running-cost expense. */
export async function updateExpenseAction(id: string, raw: NewExpense): Promise<ActionResult> {
	const actor = await userWith("costs.view_full");
	if (!actor) return fail("You don't have permission to edit expenses.");
	const parsedId = uuidSchema.safeParse(id);
	if (!parsedId.success) return fail("Invalid expense.");
	const parsed = expenseSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid expense.");
	const e = parsed.data;

	const supabase = await createClient();
	const { data: before, error: loadErr } = await supabase
		.from("expenses")
		.select("paid_on, category, amount, paid_to, method, reference, note")
		.eq("id", parsedId.data)
		.maybeSingle();
	if (loadErr) return fail(loadErr.message);
	if (!before) return fail("That expense no longer exists.");

	const reference = e.reference || (before.reference as string);
	const { error } = await supabase
		.from("expenses")
		.update({
			paid_on: e.date,
			category: e.category,
			amount: e.amount,
			paid_to: e.paidTo,
			method: e.method,
			reference,
			note: e.note,
		})
		.eq("id", parsedId.data);
	if (error) return fail(error.message);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "expense.updated",
		entity_type: "expense",
		entity_id: parsedId.data,
		old_values: {
			date: before.paid_on,
			category: before.category,
			amount: Number(before.amount),
			paidTo: before.paid_to,
			method: before.method,
			reference: before.reference,
			note: before.note,
		},
		new_values: { ...e, reference },
	});

	revalidateFinance();
	return { ok: true };
}

/** Deletes a manually recorded running-cost expense. */
export async function deleteExpenseAction(id: string): Promise<ActionResult> {
	const actor = await userWith("costs.view_full");
	if (!actor) return fail("You don't have permission to delete expenses.");
	const parsedId = uuidSchema.safeParse(id);
	if (!parsedId.success) return fail("Invalid expense.");

	const supabase = await createClient();
	const { data: deleted, error } = await supabase
		.from("expenses")
		.delete()
		.eq("id", parsedId.data)
		.select("paid_on, category, amount, paid_to, method, reference, note")
		.maybeSingle();
	if (error) return fail(error.message);
	if (!deleted) return fail("That expense no longer exists.");

	const category = deleted.category as FinanceCategory;
	const amount = Number(deleted.amount);
	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "expense.deleted",
		entity_type: "expense",
		entity_id: parsedId.data,
		old_values: {
			date: deleted.paid_on,
			category,
			amount,
			paidTo: deleted.paid_to,
			method: deleted.method,
			reference: deleted.reference,
			note: deleted.note,
		},
	});

	await notifyOwners(
		{
			eventId: "expense_deleted",
			title: `Expense deleted (${naira(amount)})`,
			body: `${actor.name} removed ${CATEGORY_LABELS[category]}: ${deleted.paid_to} (${naira(amount)}, ref ${deleted.reference}).`,
			entityId: parsedId.data,
		},
		actor.id,
	);

	revalidateFinance();
	return { ok: true };
}
