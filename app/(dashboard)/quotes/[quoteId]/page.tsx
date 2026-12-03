import type { Metadata } from "next";
import { notFound } from "next/navigation";
import QuoteDetailView from "@/components/quotes/quoteDetailView";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { getQuoteDetail } from "@/lib/data/quotes";
import { getProfileSettings } from "@/lib/profileSettings";
import { canAccessRoute, hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export async function generateMetadata({
	params,
}: PageProps<"/quotes/[quoteId]">): Promise<Metadata> {
	const { quoteId } = await params;
	const number = decodeURIComponent(quoteId);
	const detail = await getQuoteDetail(number).catch(() => null);
	return { title: detail ? `${detail.quote.id} · ${detail.quote.client}` : `Quote ${number}` };
}

export default async function QuotePage({ params }: PageProps<"/quotes/[quoteId]">) {
	const user = await requireRouteAccess("/quotes");
	const { quoteId } = await params;
	const number = decodeURIComponent(quoteId);
	const [detail, company, profile] = await Promise.all([
		getQuoteDetail(number),
		getCompanyConfig(),
		getProfileSettings(),
	]);
	if (!detail) notFound();

	const canRecordDeposit = hasPermission(user.roleKey, "invoices.edit");
	const canResend =
		hasPermission(user.roleKey, "quotes.send_any") ||
		hasPermission(user.roleKey, "quotes.create");
	const canCancel =
		hasPermission(user.roleKey, "quotes.create") ||
		hasPermission(user.roleKey, "invoices.edit") ||
		hasPermission(user.roleKey, "users.manage");

	return (
		<QuoteDetailView
			detail={detail}
			canRecordDeposit={canRecordDeposit}
			canResend={canResend}
			canCancel={canCancel}
			canOpenInvoices={canAccessRoute(user.roleKey, "/invoices")}
			canOpenWorkOrders={canAccessRoute(user.roleKey, "/work-orders")}
			brandName={company.details.tradingName || "Majeurs"}
			whatsappTemplate={company.sending.whatsappMessage}
			emailSignature={profile.emailSignature}
		/>
	);
}
