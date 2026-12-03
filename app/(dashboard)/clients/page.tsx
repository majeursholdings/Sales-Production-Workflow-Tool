import type { Metadata } from "next";
import ClientsPageView from "@/components/pages/clients";
import { getClients } from "@/lib/data/clients";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { hasPermission, isOwnerAppRole } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = { title: "Clients" };

export default async function ClientsPage() {
	const user = await requireRouteAccess("/clients");
	const [clients, settings] = await Promise.all([getClients(), getCompanyConfig()]);
	const canEdit =
		hasPermission(user.roleKey, "quotes.create") ||
		hasPermission(user.roleKey, "pricing_rules.edit") ||
		hasPermission(user.roleKey, "users.manage");
	return (
		<ClientsPageView
			clients={clients}
			canEdit={canEdit}
			canDelete={isOwnerAppRole(user.roleKey)}
			tradeTiers={settings.tiers}
		/>
	);
}
