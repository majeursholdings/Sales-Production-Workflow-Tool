import PageWrapper from "@/components/layout/pageWrapper";
import PurchaseOrdersPageContent from "@/components/purchaseOrders/purchaseOrdersPageContent";
import type { CompanyAddress } from "@/lib/companySettings";
import type { Inventory } from "@/lib/inventory";
import type { PurchaseOrder } from "@/lib/purchaseOrders";
import type { SupplierCatalog } from "@/lib/suppliers";

export default function PurchaseOrdersPage({
	orders,
	inventory,
	catalog,
	today,
	userName,
	canEdit,
	canApprove,
	approvalLimit,
	addresses,
	initialPo,
}: {
	orders: PurchaseOrder[];
	inventory: Inventory;
	catalog: SupplierCatalog;
	today: string;
	userName: string;
	canEdit: boolean;
	canApprove: boolean;
	approvalLimit: number;
	addresses: CompanyAddress[];
	initialPo?: string;
}) {
	return (
		<PageWrapper>
			<PurchaseOrdersPageContent
				orders={orders}
				inventory={inventory}
				catalog={catalog}
				today={today}
				userName={userName}
				canEdit={canEdit}
				canApprove={canApprove}
				approvalLimit={approvalLimit}
				addresses={addresses}
				initialPo={initialPo}
			/>
		</PageWrapper>
	);
}
