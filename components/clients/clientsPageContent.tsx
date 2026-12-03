"use client";

import { Suspense, useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import {
	createClientAction,
	deleteClientAction,
	updateClientAction,
	type ClientInput,
} from "@/app/(dashboard)/clients/actions";
import { Button } from "@/components/common/buttons";
import PageTitle from "@/components/layout/pageTitle";
import type { Client } from "@/lib/clients";
import type { TradeTier } from "@/lib/companySettings";
import { splitName } from "@/lib/names";
import AddClientDrawer from "./addClientDrawer";
import ClientsTable from "./clientsTable";
import ClientsTableSkeleton from "./clientsTableSkeleton";

export const clientsTitle = {
	pageTitle: "Clients",
	pageDescription:
		"Everyone Majeurs quotes for. Add someone here before their first quote, or they're added when a quote is sent.",
};

function toClientInput(draft: Client): ClientInput {
	const fallbackPhone = draft.contact.split(" · ")[0] ?? "";
	const phone = draft.phone ?? (fallbackPhone === draft.email ? "" : fallbackPhone);
	return {
		title: draft.title ?? "",
		firstName: draft.firstName ?? splitName(draft.name).firstName,
		surname: draft.surname ?? splitName(draft.name).surname,
		phone,
		email: draft.email,
		type: draft.type,
		company: draft.company,
		location: draft.location,
		addressParts: draft.addressParts ?? null,
		birthday: draft.birthday ?? "",
		preferredContact: draft.preferredContact || "WhatsApp",
		source: draft.source,
		sourceDetail: draft.sourceDetail ?? "",
		notes: draft.notes ?? "",
	};
}

/**
 * The page title (with its "Add new client" button) and the table share the
 * client list, so both live here.
 */
export default function ClientsPageContent({
	clients,
	canEdit,
	canDelete,
	tradeTiers,
}: {
	clients: Client[];
	canEdit: boolean;
	canDelete: boolean;
	tradeTiers: TradeTier[];
}) {
	const [drawer, setDrawer] = useState<{ kind: "new" } | { kind: "edit"; client: Client } | null>(
		null,
	);

	return (
		<>
			<PageTitle
				{...clientsTitle}
				actions={
					canEdit && (
						<Button variant="primary" onClick={() => setDrawer({ kind: "new" })}>
							<Plus />
							Add new client
						</Button>
					)
				}
			/>
			{/* the table keeps its search, filters and page in the URL, which needs Suspense on a static page */}
			<Suspense fallback={<ClientsTableSkeleton />}>
				<ClientsTable
					clients={clients}
					canEdit={canEdit}
					canDelete={canDelete}
					onAdd={canEdit ? () => setDrawer({ kind: "new" }) : undefined}
					onEdit={(client) => setDrawer({ kind: "edit", client })}
					onDelete={async (client) => {
						const result = await deleteClientAction(client.id);
						if (!result.ok) {
							toast.error(result.message);
							return;
						}
						toast.success(`${client.name} deleted.`);
					}}
				/>
			</Suspense>
			{drawer && (
				<AddClientDrawer
					key={drawer.kind === "edit" ? drawer.client.id : "new"}
					clients={clients}
					initial={drawer.kind === "edit" ? drawer.client : undefined}
					tradeTiers={tradeTiers}
					onClose={() => setDrawer(null)}
					onAdd={async (draft) => {
						const payload = toClientInput(draft);
						const isEdit = drawer.kind === "edit";
						const result = isEdit
							? await updateClientAction(drawer.client.id, payload)
							: await createClientAction(payload);
						if (!result.ok) {
							toast.error(result.message);
							return;
						}
						setDrawer(null);
						toast.success(
							isEdit
								? `${result.data.name} updated.`
								: `${result.data.name} added to clients.`,
						);
					}}
				/>
			)}
		</>
	);
}
