import type { Metadata } from "next";
import dayjs from "dayjs";
import InventoryPageView from "@/components/pages/inventory";
import { getCompanyConfig } from "@/lib/data/companySettings";
import {
	getArchivedParts,
	getInventory,
	getStockOnlyInventory,
	getPurchaseOrders,
	getSupplierCatalog,
} from "@/lib/data/procurement";
import { hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = {
	title: "Inventory & parts",
};

export default async function InventoryPage() {
	const user = await requireRouteAccess("/inventory");
	const canEdit = hasPermission(user.roleKey, "materials.edit");
	const canViewPrices = hasPermission(user.roleKey, "materials.view_prices");
	const canCreatePO = hasPermission(user.roleKey, "purchase_orders.edit");
	// The production team sees stock only: no costs, suppliers or purchase orders
	const stockOnly = !hasPermission(user.roleKey, "materials.view");

	const [inventory, archivedParts, orders, catalog, settings] = await Promise.all([
		stockOnly ? getStockOnlyInventory() : getInventory(),
		canEdit ? getArchivedParts() : Promise.resolve([]),
		stockOnly ? Promise.resolve([]) : getPurchaseOrders(),
		stockOnly
			? Promise.resolve({ suppliers: [], preferred: {}, materials: [] })
			: getSupplierCatalog(),
		getCompanyConfig(),
	]);
	const poApprovalLimit = settings.tax.poApprovalLimit;
	return (
		<InventoryPageView
			inventory={inventory}
			archivedParts={archivedParts}
			orders={orders}
			catalog={catalog}
			today={dayjs().format("YYYY-MM-DD")}
			approvalLimit={poApprovalLimit}
			userName={user.name}
			canEdit={canEdit}
			canViewPrices={canViewPrices && !stockOnly}
			canViewSuppliers={!stockOnly}
			canCreatePO={canCreatePO}
		/>
	);
}
