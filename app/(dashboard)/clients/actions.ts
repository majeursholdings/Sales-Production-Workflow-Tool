"use server";

import dayjs from "dayjs";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { normalizeNigerianPhone } from "@/components/forms/form.validators";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { addressLine } from "@/lib/address";
import { optionalPostalAddressSchema } from "@/lib/address/schema";
import type { Client } from "@/lib/clients";
import { CLIENT_COLUMNS, toClient, type ClientRowDb } from "@/lib/data/clients";
import { joinName } from "@/lib/names";
import { nameSchemaParts } from "@/lib/nameSchema";
import { createClient } from "@/utils/supabase/server";

const NO_EDIT = "You don't have permission to add or edit clients.";

/** Mirrors `public.clients` INSERT/UPDATE RLS: sales, customer care, accounting, MD, GM. */
async function clientEditor() {
	return (
		(await userWith("quotes.create")) ??
		(await userWith("pricing_rules.edit")) ??
		(await userWith("users.manage"))
	);
}

function revalidateClients() {
	revalidatePath("/clients");
	revalidatePath("/quotes", "layout");
	revalidatePath("/settings/trade");
	revalidatePath("/work-orders", "layout");
	revalidatePath("/");
}

const clientSchema = z
	.object({
		...nameSchemaParts,
		phone: z.string().trim().max(40, "Phone number is too long.").default(""),
		email: z
			.string()
			.trim()
			.max(254, "Email is too long.")
			.default("")
			.refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email address."),
		type: z.enum(["Individual", "Trade"]),
		company: z.string().trim().max(120, "Company name is too long.").default(""),
		location: z.string().trim().max(300, "Address is too long.").default(""),
		/** When given, `location` is written out from it. */
		addressParts: optionalPostalAddressSchema,
		/** "MM-DD" from the day-and-month picker, e.g. "05-21" for 21 May; empty when not given. */
		birthday: z
			.string()
			.trim()
			.default("")
			.refine(
				(v) => !v || (/^\d{2}-\d{2}$/.test(v) && dayjs(`2000-${v}`).format("MM-DD") === v),
				"Pick the birthday from the calendar",
			),
		preferredContact: z.string().trim().max(40).default("WhatsApp"),
		source: z.string().trim().max(80).default("Referral"),
		sourceDetail: z.string().trim().max(120).default(""),
		notes: z.string().trim().max(2000, "Notes are too long.").default(""),
	})
	.refine((v) => v.type !== "Trade" || v.company.trim().length > 0, {
		message: "Enter the company name for trade clients.",
		path: ["company"],
	});

export type ClientInput = z.input<typeof clientSchema>;

export async function createClientAction(rawInput: ClientInput): Promise<ActionResult<Client>> {
	const actor = await clientEditor();
	if (!actor) return fail(NO_EDIT);

	const parsed = clientSchema.safeParse(rawInput);
	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? "Invalid client details.");
	}

	const input = parsed.data;
	const phoneKey = normalizeNigerianPhone(input.phone);
	const tier = input.type === "Trade" ? "Starter · no discount yet" : "";
	const sourceLabel =
		input.source === "Social media" && input.sourceDetail ? input.sourceDetail : input.source;

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("clients")
		.insert({
			// The trigger keeps `name` in step; set here too so the insert reads clearly.
			name: joinName(input),
			title: input.title,
			first_name: input.firstName,
			surname: input.surname,
			phone: input.phone,
			phone_key: phoneKey,
			email: input.email,
			client_type: input.type,
			company: input.type === "Trade" ? input.company : "",
			location: input.addressParts ? addressLine(input.addressParts) : input.location,
			address_parts: input.addressParts,
			birthday: input.birthday,
			preferred_contact: input.preferredContact,
			source: sourceLabel,
			source_detail: input.sourceDetail,
			trade_tier: tier,
			notes: input.notes,
			created_by: actor.id,
		})
		.select(CLIENT_COLUMNS)
		.single();

	if (error || !data) {
		return fail(error?.message ?? "Could not add client.");
	}

	const client = toClient(data as unknown as ClientRowDb);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "client.created",
		entity_type: "client",
		entity_id: client.id,
		new_values: { name: client.name, client_type: client.type, email: client.email },
	});

	revalidateClients();
	return { ok: true, data: client };
}

export async function updateClientAction(
	clientId: string,
	rawInput: ClientInput,
): Promise<ActionResult<Client>> {
	const actor = await clientEditor();
	if (!actor) return fail(NO_EDIT);

	const parsedId = z.string().uuid("Invalid client ID.").safeParse(clientId);
	if (!parsedId.success) return fail("Invalid client ID.");

	const parsed = clientSchema.safeParse(rawInput);
	if (!parsed.success) {
		return fail(parsed.error.issues[0]?.message ?? "Invalid client details.");
	}

	const input = parsed.data;
	const phoneKey = normalizeNigerianPhone(input.phone);
	const sourceLabel =
		input.source === "Social media" && input.sourceDetail ? input.sourceDetail : input.source;

	const supabase = await createClient();
	const { data: before, error: loadErr } = await supabase
		.from("clients")
		.select("name, client_type, company, phone, email, location, birthday")
		.eq("id", parsedId.data)
		.maybeSingle();
	if (loadErr) return fail(loadErr.message);
	if (!before) return fail("That client no longer exists.");

	const { error: updateErr } = await supabase
		.from("clients")
		.update({
			name: joinName(input),
			title: input.title,
			first_name: input.firstName,
			surname: input.surname,
			phone: input.phone,
			phone_key: phoneKey,
			email: input.email,
			client_type: input.type,
			company: input.type === "Trade" ? input.company : "",
			location: input.addressParts ? addressLine(input.addressParts) : input.location,
			address_parts: input.addressParts,
			birthday: input.birthday,
			preferred_contact: input.preferredContact,
			source: sourceLabel,
			source_detail: input.sourceDetail,
			notes: input.notes,
		})
		.eq("id", parsedId.data);
	if (updateErr) return fail(updateErr.message);

	// Re-read after update so any trigger-recalculated `trade_tier` / `name` comes back fresh
	const { data: updated, error: reloadErr } = await supabase
		.from("clients")
		.select(CLIENT_COLUMNS)
		.eq("id", parsedId.data)
		.single();
	if (reloadErr || !updated) {
		return fail(reloadErr?.message ?? "Could not reload updated client.");
	}

	const client = toClient(updated as unknown as ClientRowDb);

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "client.updated",
		entity_type: "client",
		entity_id: client.id,
		old_values: before,
		new_values: {
			name: client.name,
			client_type: client.type,
			company: client.company,
			phone: client.phone,
			email: client.email,
			location: client.location,
			birthday: client.birthday,
		},
	});

	revalidateClients();
	return { ok: true, data: client };
}

export async function deleteClientAction(clientId: string): Promise<ActionResult> {
	const actor = await userWith("users.manage");
	if (!actor) return fail("Only the MD or GM can delete clients.");
	const parsed = z.string().uuid().safeParse(clientId);
	if (!parsed.success) {
		return fail("Invalid client ID.");
	}

	const supabase = await createClient();
	const { data: deleted, error } = await supabase
		.from("clients")
		.delete()
		.eq("id", parsed.data)
		.select("id, name");
	if (error) {
		return fail(error.message);
	}
	if (!deleted?.length) {
		return fail("Client not found or you don't have permission to delete it.");
	}

	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "client.deleted",
		entity_type: "client",
		entity_id: parsed.data,
		old_values: { name: deleted[0].name },
	});

	revalidateClients();
	return { ok: true };
}
