import type { Metadata } from "next";
import dayjs from "dayjs";
import SuppliersPageView from "@/components/pages/suppliers";
import { getInactiveSuppliers, getSupplierCatalog } from "@/lib/data/procurement";
import { hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = {
	title: "Suppliers",
};

export default async function SuppliersPage() {
	const user = await requireRouteAccess("/suppliers");
	const canEdit = hasPermission(user.roleKey, "materials.edit");
	const [catalog, inactiveSuppliers] = await Promise.all([
		getSupplierCatalog(),
		canEdit ? getInactiveSuppliers() : Promise.resolve([]),
	]);
	return (
		<SuppliersPageView
			catalog={catalog}
			inactiveSuppliers={inactiveSuppliers}
			today={dayjs().format("YYYY-MM-DD")}
			canEdit={canEdit}
		/>
	);
}
