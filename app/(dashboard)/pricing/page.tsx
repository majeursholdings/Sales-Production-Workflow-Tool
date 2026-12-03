import type { Metadata } from "next";
import PricingPageView from "@/components/pages/pricing";
import { getMarkupCategories, getPricingHistory, getPricingRules } from "@/lib/data/pricing";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = { title: "Pricing & margins" };

export default async function PricingPage() {
	await requireRouteAccess("/pricing");
	const [categories, rules, history] = await Promise.all([
		getMarkupCategories(),
		getPricingRules(),
		getPricingHistory(),
	]);
	return <PricingPageView categories={categories} rules={rules} history={history} />;
}
