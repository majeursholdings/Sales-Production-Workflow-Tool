import type { Metadata } from "next";
import dayjs from "dayjs";
import PageWrapper from "@/components/layout/pageWrapper";
import NewPurchaseOrderContent from "@/components/purchaseOrders/newPurchaseOrderContent";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { getOpenJobCardOptions } from "@/lib/data/jobCards";
import { getInventory, getPurchaseOrders, getSupplierCatalog } from "@/lib/data/procurement";
import { requirePermission } from "@/lib/session";

export const metadata: Metadata = {
	title: "New purchase order",
};

export default async function NewPurchaseOrderPage({
	searchParams,
}: {
	searchParams: Promise<{ supplier?: string; jobCard?: string }>;
}) {
	const user = await requirePermission("purchase_orders.edit");
	const [{ supplier, jobCard }, orders, inventory, catalog, settings, openJobCards] =
		await Promise.all([
			searchParams,
			getPurchaseOrders(),
			getInventory(),
			getSupplierCatalog(),
			getCompanyConfig(),
			getOpenJobCardOptions(),
		]);
	const poApprovalLimit = settings.tax.poApprovalLimit;
	return (
		<PageWrapper>
			<NewPurchaseOrderContent
				orders={orders}
				inventory={inventory}
				catalog={catalog}
				openJobCards={openJobCards}
				today={dayjs().format("YYYY-MM-DD")}
				userName={user.name}
				approvalLimit={poApprovalLimit}
				addresses={settings.addresses}
				initialSupplierId={supplier}
				initialJobCard={jobCard}
			/>
		</PageWrapper>
	);
}
