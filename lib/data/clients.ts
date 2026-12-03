import { normalizeNigerianPhone } from "@/components/forms/form.validators";
import { parseAddress } from "@/lib/address";
import type { Client, ClientType } from "@/lib/clients";
import { createClient } from "@/utils/supabase/server";

export const CLIENT_COLUMNS =
	"id, name, title, first_name, surname, phone, phone_key, email, client_type, company, location, address_parts, birthday, preferred_contact, source, source_detail, notes, quotes_count, total_spent, last_activity_label, trade_tier";

export type ClientRowDb = {
	id: string;
	name: string;
	title: string | null;
	first_name: string | null;
	surname: string | null;
	phone: string | null;
	phone_key: string | null;
	email: string | null;
	client_type: string;
	company: string | null;
	location: string | null;
	address_parts: unknown;
	birthday: string | null;
	preferred_contact: string | null;
	source: string | null;
	source_detail: string | null;
	notes: string | null;
	quotes_count: number | string | null;
	total_spent: number | string | null;
	last_activity_label: string | null;
	trade_tier: string | null;
};

export function toClient(row: ClientRowDb): Client {
	const phone = row.phone ?? "";
	const email = row.email ?? "";
	return {
		id: row.id,
		name: row.name,
		title: row.title ?? "",
		firstName: row.first_name ?? "",
		surname: row.surname ?? "",
		phone,
		contact: [phone, email].filter(Boolean).join(" · "),
		phoneKey: row.phone_key ?? normalizeNigerianPhone(phone),
		email,
		type: row.client_type as ClientType,
		company: row.company ?? "",
		location: row.location ?? "",
		addressParts: row.address_parts ? parseAddress(row.address_parts) : null,
		birthday: row.birthday ?? "",
		preferredContact: row.preferred_contact ?? "WhatsApp",
		source: row.source ?? "",
		sourceDetail: row.source_detail ?? "",
		notes: row.notes ?? "",
		quotes: Number(row.quotes_count ?? 0),
		spent: Number(row.total_spent ?? 0),
		last: row.last_activity_label ?? "No quotes yet",
		tier: row.trade_tier ?? "",
	};
}

export async function getClients(): Promise<Client[]> {
	const supabase = await createClient();
	const { data, error } = await supabase
		.from("clients")
		.select(CLIENT_COLUMNS)
		.order("last_activity_at", { ascending: false });

	if (error) {
		throw new Error(`Failed to load clients: ${error.message}`);
	}

	return ((data ?? []) as unknown as ClientRowDb[]).map(toClient);
}
