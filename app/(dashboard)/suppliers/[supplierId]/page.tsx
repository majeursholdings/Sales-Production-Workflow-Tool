import type { Metadata } from "next";
import { notFound } from "next/navigation";
import PageWrapper from "@/components/layout/pageWrapper";
import SupplierDetailView from "@/components/suppliers/supplierDetailView";
import { getSupplierCatalog } from "@/lib/data/procurement";
import { hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export async function generateMetadata({
	params,
}: PageProps<"/suppliers/[supplierId]">): Promise<Metadata> {
	const { supplierId } = await params;
	const catalog = await getSupplierCatalog().catch(() => null);
	const supplier = catalog?.suppliers.find((s) => s.id === supplierId);
	return { title: supplier ? `${supplier.business} — Suppliers` : "Supplier" };
}

export default async function SupplierPage({ params }: PageProps<"/suppliers/[supplierId]">) {
	const user = await requireRouteAccess("/suppliers");
	const { supplierId } = await params;
	const catalog = await getSupplierCatalog();
	if (!catalog.suppliers.some((s) => s.id === supplierId)) notFound();
	return (
		<PageWrapper>
			<SupplierDetailView
				catalog={catalog}
				supplierId={supplierId}
				canEdit={hasPermission(user.roleKey, "materials.edit")}
				canCreatePO={hasPermission(user.roleKey, "purchase_orders.edit")}
			/>
		</PageWrapper>
	);
}
