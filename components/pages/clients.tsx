import ClientsPageContent from "@/components/clients/clientsPageContent";
import PageWrapper from "@/components/layout/pageWrapper";
import type { Client } from "@/lib/clients";
import type { TradeTier } from "@/lib/companySettings";

export default function ClientsPage({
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
	return (
		<PageWrapper>
			<ClientsPageContent
				clients={clients}
				canEdit={canEdit}
				canDelete={canDelete}
				tradeTiers={tradeTiers}
			/>
		</PageWrapper>
	);
}
