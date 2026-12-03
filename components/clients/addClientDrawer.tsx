"use client";

import { Drawer } from "@/components/common/drawer";
import type { Client } from "@/lib/clients";
import type { TradeTier } from "@/lib/companySettings";
import ClientForm from "./clientForm";

export default function AddClientDrawer({
	clients,
	initial,
	tradeTiers,
	onAdd,
	onClose,
}: {
	clients: Client[];
	/** When provided, edits this client instead of adding a new one. */
	initial?: Client;
	tradeTiers?: TradeTier[];
	onAdd: (client: Client) => void | Promise<void>;
	onClose: () => void;
}) {
	const isEdit = Boolean(initial);
	return (
		<Drawer
			title={isEdit ? `Edit ${initial?.name ?? "client"}` : "Add new client"}
			description={
				isEdit
					? "Update contact details, delivery address, birthday, trade status, or notes."
					: "We check for duplicates by phone and email as you type."
			}
			onClose={onClose}
		>
			<ClientForm
				clients={clients}
				initial={initial}
				tradeTiers={tradeTiers}
				onSubmit={onAdd}
				onCancel={onClose}
			/>
		</Drawer>
	);
}
