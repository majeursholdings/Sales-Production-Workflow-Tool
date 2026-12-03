import PageWrapper from "@/components/layout/pageWrapper";
import SuppliersPageContent, {
	type InactiveSupplier,
} from "@/components/suppliers/suppliersPageContent";
import type { SupplierCatalog } from "@/lib/suppliers";

export default function SuppliersPage({
	catalog,
	inactiveSuppliers,
	today,
	canEdit,
}: {
	catalog: SupplierCatalog;
	inactiveSuppliers: InactiveSupplier[];
	today: string;
	canEdit: boolean;
}) {
	return (
		<PageWrapper>
			<SuppliersPageContent
				catalog={catalog}
				inactiveSuppliers={inactiveSuppliers}
				today={today}
				canEdit={canEdit}
			/>
		</PageWrapper>
	);
}
