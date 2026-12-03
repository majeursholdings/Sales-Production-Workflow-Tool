import type { Metadata } from "next";
import dayjs from "dayjs";
import CostRequestsPageView from "@/components/pages/costRequests";
import { getCostRequests } from "@/lib/data/costRequests";
import { getInventory, getSupplierCatalog } from "@/lib/data/procurement";
import type { Inventory } from "@/lib/inventory";
import { hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";
import type { SupplierCatalog } from "@/lib/suppliers";

export const metadata: Metadata = {
	title: "Cost requests",
};

const EMPTY_INVENTORY: Inventory = { parts: [], demand: [] };
const EMPTY_CATALOG: SupplierCatalog = { suppliers: [], preferred: {}, materials: [] };

export default async function CostRequestsPage({
	searchParams,
}: {
	searchParams: Promise<{ request?: string }>;
}) {
	const user = await requireRouteAccess("/cost-requests");
	const canReview = hasPermission(user.roleKey, "materials.edit");
	const [{ request }, requests, inventory, catalog] = await Promise.all([
		searchParams,
		getCostRequests(),
		canReview ? getInventory() : Promise.resolve(EMPTY_INVENTORY),
		canReview ? getSupplierCatalog() : Promise.resolve(EMPTY_CATALOG),
	]);
	return (
		<CostRequestsPageView
			requests={requests}
			inventory={inventory}
			catalog={catalog}
			now={dayjs().toISOString()}
			canReview={canReview}
			initialRequestId={request}
		/>
	);
}
