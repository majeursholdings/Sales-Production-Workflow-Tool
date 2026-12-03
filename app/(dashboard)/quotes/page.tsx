import type { Metadata } from "next";
import QuotesPageView from "@/components/pages/quotes";
import { getQuotes, getQuotesOverview } from "@/lib/data/quotes";
import { hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = { title: "Quotes" };

export default async function QuotesPage() {
	const user = await requireRouteAccess("/quotes");
	const [overview, quotes] = await Promise.all([getQuotesOverview(), getQuotes()]);
	const canCreate = hasPermission(user.roleKey, "quotes.create");
	const canDeleteDraft = canCreate || hasPermission(user.roleKey, "users.manage");
	return (
		<QuotesPageView
			overview={overview}
			quotes={quotes}
			canCreate={canCreate}
			canDeleteDraft={canDeleteDraft}
		/>
	);
}
