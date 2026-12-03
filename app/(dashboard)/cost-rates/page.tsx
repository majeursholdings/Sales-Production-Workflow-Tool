import type { Metadata } from "next";
import CostRatesPageView from "@/components/pages/costRates";
import { getOverheadInputs } from "@/lib/data/costRates";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = { title: "Cost rates" };

export default async function CostRatesPage() {
	await requireRouteAccess("/cost-rates");
	return <CostRatesPageView overhead={await getOverheadInputs()} />;
}
