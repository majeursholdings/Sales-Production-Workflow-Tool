"use server";

import { lagosToday } from "@/lib/lagosTime";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { formatNaira } from "@/lib/currency";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { getInvoiceDetail } from "@/lib/data/invoices";
import { formatSender, sendEmail } from "@/lib/email/mailer";
import { invoiceClientEmail } from "@/lib/email/templates";
import { balanceOf } from "@/lib/invoices";
import { notifyRoles } from "@/lib/notifications";
import { getProfileSettings } from "@/lib/profileSettings";
import { canAccessRoute } from "@/lib/roles";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const MAX_MONEY = 1_000_000_000_000;
const invoiceNumberSchema = z.string().trim().min(1).max(64);

const paymentSchema = z.object({
	amount: z
		.number()
		.positive("Enter an amount greater than ₦0.")
		.max(MAX_MONEY, "Amount is too large."),
	reference: z
		.string()
		.trim()
		.min(1, "Enter the transfer reference.")
		.max(120, "Reference is too long."),
	date: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date the payment landed.")
		.refine((d) => d <= lagosToday(), "The date can't be in the future."),
	method: z.enum(["transfer", "cash", "pos"]).default("transfer"),
});

/** Records a balance or part payment on an invoice. The database refuses anything over what's owed. */
export async function recordInvoicePaymentAction(
	rawInvoiceNumber: string,
	raw: z.input<typeof paymentSchema>,
): Promise<ActionResult<{ balance: number }>> {
	const actor = await userWith("invoices.edit");
	if (!actor) return fail("You don't have permission to record payments.");
	const num = invoiceNumberSchema.safeParse(rawInvoiceNumber);
	if (!num.success) return fail("Invalid invoice number.");
	const invoiceNumber = num.data;
	const parsed = paymentSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid payment.");
	const amount = Math.round(parsed.data.amount * 100) / 100;
	const { reference, date, method } = parsed.data;

	const supabase = await createClient();
	const { data, error } = await supabase.rpc("record_invoice_payment", {
		p_invoice_number: invoiceNumber,
		p_amount: amount,
		p_paid_on: date,
		p_reference: reference,
		p_method: method,
		p_actor_name: actor.name,
	});
	if (error) return fail(error.message);
	const balance = Number(data);

	const { data: inv } = await supabase
		.from("invoices")
		.select("bill_to_name")
		.eq("number", invoiceNumber)
		.maybeSingle();
	const clientName = (inv?.bill_to_name as string) || "Client";

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "invoice.payment_recorded",
		entity_type: "invoice",
		entity_id: invoiceNumber,
		new_values: { amount, reference, date, method, balance },
	});

	if (balance === 0) {
		await notifyRoles(
			["production", "sales", "customer_care", "superadmin"],
			{
				eventId: "invoice_paid_in_full",
				title: `Invoice ${invoiceNumber} paid in full`,
				body: `${clientName}'s balance (${formatNaira(amount)}, ref ${reference}) was recorded by ${actor.name}. Order is cleared for delivery.`,
				href: `/invoices/${encodeURIComponent(invoiceNumber)}`,
				entityType: "invoice",
				entityId: invoiceNumber,
			},
			actor.id,
		);
	} else {
		await notifyRoles(
			["sales", "customer_care", "superadmin"],
			{
				eventId: "invoice_part_payment",
				title: `Payment recorded on ${invoiceNumber}`,
				body: `${formatNaira(amount)} received from ${clientName} (ref ${reference}). Balance remaining: ${formatNaira(balance)}.`,
				href: `/invoices/${encodeURIComponent(invoiceNumber)}`,
				entityType: "invoice",
				entityId: invoiceNumber,
			},
			actor.id,
		);
	}

	revalidatePath("/invoices", "layout");
	revalidatePath("/finance");
	revalidatePath("/clients");
	revalidatePath("/work-orders", "layout");
	revalidatePath("/quotes", "layout");
	revalidatePath("/");
	return { ok: true, data: { balance } };
}

/**
 * Emails an invoice to the client using Settings → Email & WhatsApp (sender,
 * Accounting CC toggle) and the sender's email signature from Settings → Profile.
 */
export async function sendInvoiceEmailAction(
	rawInvoiceNumber: string,
): Promise<ActionResult<{ to: string; ccCount: number }>> {
	const actor = await userWith("invoices.send");
	// Only roles that can open Invoices (MD, GM, Accounting) may email them.
	if (!actor || !canAccessRoute(actor.roleKey, "/invoices")) {
		return fail("You don't have permission to email invoices.");
	}
	const num = invoiceNumberSchema.safeParse(rawInvoiceNumber);
	if (!num.success) return fail("Invalid invoice number.");
	const invoiceNumber = num.data;

	const [detail, company, profile] = await Promise.all([
		getInvoiceDetail(invoiceNumber),
		getCompanyConfig(),
		getProfileSettings(),
	]);
	if (!detail) return fail("Invoice not found.");

	const to = detail.billTo.email.trim();
	if (!to || !z.email().safeParse(to).success) {
		return fail("This client doesn't have a valid email address.");
	}

	let cc: string[] = [];
	if (company.sending.ccAccountingOnInvoices && hasAdminClient()) {
		const admin = createAdminClient();
		const { data: accountingRoles } = await admin
			.from("user_roles")
			.select("user_id")
			.eq("role", "accounting");
		const ids = (accountingRoles ?? []).map((r) => r.user_id as string);
		if (ids.length > 0) {
			const { data: profiles } = await admin
				.from("profiles")
				.select("email")
				.in("id", ids)
				.eq("is_active", true);
			cc = (profiles ?? [])
				.map((p) => String(p.email ?? "").trim())
				.filter((e) => e && e.toLowerCase() !== to.toLowerCase());
		}
	}

	const { invoice, lines, subtotal, vatRate } = detail;
	const vat = invoice.total - subtotal;
	const balance = balanceOf(invoice);
	const paid = Math.max(0, invoice.total - balance);

	const res = await sendEmail(
		invoiceClientEmail({
			to,
			from: formatSender(company.sending.senderName, company.sending.fromEmail),
			replyTo: actor.email,
			cc,
			invoiceNumber: invoice.id,
			quoteRef: `Quote ${invoice.quoteNumber} v${invoice.quoteVersion}`,
			lines: lines.map((l) => ({
				name: l.name,
				qty: l.qty,
				amountFormatted: formatNaira(l.qty * l.unit),
			})),
			subtotalFormatted: formatNaira(subtotal),
			vatLabel: `VAT (${+(vatRate * 100).toFixed(2)}%)`,
			vatFormatted: formatNaira(vat),
			totalFormatted: formatNaira(invoice.total),
			paidFormatted: formatNaira(paid),
			balanceFormatted: formatNaira(balance),
			company: company.details,
			bank: company.bank,
			invoiceFooter: company.terms.invoiceFooter,
			signature: profile.emailSignature,
		}),
	);
	if (!res.ok) return res;

	const supabase = await createClient();
	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "invoice.emailed",
		entity_type: "invoice",
		entity_id: invoice.id,
		new_values: { to, cc },
	});

	return { ok: true, data: { to, ccCount: cc.length } };
}
