import InventoryPageContent from "@/components/inventory/inventoryPageContent";
import PageWrapper from "@/components/layout/pageWrapper";
import type { Inventory, Part } from "@/lib/inventory";
import type { PurchaseOrder } from "@/lib/purchaseOrders";
import type { SupplierCatalog } from "@/lib/suppliers";

export default function InventoryPage({
	inventory,
	archivedParts,
	orders,
	catalog,
	today,
	userName,
	approvalLimit,
	canEdit,
	canViewPrices,
	canCreatePO,
}: {
	inventory: Inventory;
	archivedParts: Part[];
	orders: PurchaseOrder[];
	catalog: SupplierCatalog;
	today: string;
	userName: string;
	approvalLimit: number;
	canEdit: boolean;
	canViewPrices: boolean;
	canCreatePO: boolean;
}) {
	return (
		<PageWrapper>
			<InventoryPageContent
				inventory={inventory}
				archivedParts={archivedParts}
				orders={orders}
				catalog={catalog}
				today={today}
				userName={userName}
				approvalLimit={approvalLimit}
				canEdit={canEdit}
				canViewPrices={canViewPrices}
				canCreatePO={canCreatePO}
			/>
		</PageWrapper>
	);
}
