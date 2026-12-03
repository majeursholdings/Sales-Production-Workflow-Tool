import type { Metadata } from "next";
import dayjs from "dayjs";
import PurchaseOrdersPageView from "@/components/pages/purchaseOrders";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { getInventory, getPurchaseOrders, getSupplierCatalog } from "@/lib/data/procurement";
import { hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = {
	title: "Purchase orders",
};

export default async function PurchaseOrdersPage({
	searchParams,
}: {
	searchParams: Promise<{ po?: string }>;
}) {
	const user = await requireRouteAccess("/purchase-orders");
	const [{ po }, orders, inventory, catalog, settings] = await Promise.all([
		searchParams,
		getPurchaseOrders(),
		getInventory(),
		getSupplierCatalog(),
		getCompanyConfig(),
	]);
	const poApprovalLimit = settings.tax.poApprovalLimit;
	return (
		<PurchaseOrdersPageView
			orders={orders}
			inventory={inventory}
			catalog={catalog}
			today={dayjs().format("YYYY-MM-DD")}
			userName={user.name}
			approvalLimit={poApprovalLimit}
			canEdit={hasPermission(user.roleKey, "purchase_orders.edit")}
			canApprove={user.roleKey === "md" || user.roleKey === "gm"}
			addresses={settings.addresses}
			initialPo={po}
		/>
	);
}
