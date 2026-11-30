import { notFound } from "next/navigation";
import { isOwnerRole } from "@/components/layout/navigation";
import QuoteDetailView from "@/components/quotes/quoteDetailView";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { getQuoteDetail } from "@/lib/data/quotes";
import { getProfileSettings } from "@/lib/profileSettings";
import { requireRouteAccess } from "@/lib/session";

export default async function QuotePage({ params }: PageProps<"/quotes/[quoteId]">) {
	const user = await requireRouteAccess("/quotes");
	const { quoteId } = await params;
	const [detail, company, profile] = await Promise.all([
		getQuoteDetail(quoteId),
		getCompanyConfig(),
		getProfileSettings(),
	]);
	if (!detail) notFound();
	// MD, GM and Accounting record deposits
	const canRecordDeposit = isOwnerRole(user.role) || /accounting/i.test(user.role);
	return (
		<QuoteDetailView
			detail={detail}
			canRecordDeposit={canRecordDeposit}
			brandName={company.details.tradingName || "Majeurs"}
			whatsappTemplate={company.sending.whatsappMessage}
			emailSignature={profile.emailSignature}
		/>
	);
}
