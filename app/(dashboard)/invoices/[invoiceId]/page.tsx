import type { Metadata } from "next";
import dayjs from "dayjs";
import { notFound } from "next/navigation";
import InvoiceDetailView from "@/components/invoices/invoiceDetailView";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { getInvoiceDetail, getRecentOtherInvoices } from "@/lib/data/invoices";
import { statusOf } from "@/lib/invoices";
import { canAccessRoute, hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export async function generateMetadata({
	params,
}: PageProps<"/invoices/[invoiceId]">): Promise<Metadata> {
	const { invoiceId } = await params;
	const number = decodeURIComponent(invoiceId);
	const detail = await getInvoiceDetail(number).catch(() => null);
	return {
		title: detail ? `${detail.invoice.id} · ${detail.invoice.client}` : `Invoice ${number}`,
	};
}

export default async function InvoicePage({ params }: PageProps<"/invoices/[invoiceId]">) {
	const user = await requireRouteAccess("/invoices");
	const { invoiceId } = await params;
	const number = decodeURIComponent(invoiceId);
	const [detail, recentOthers, settings] = await Promise.all([
		getInvoiceDetail(number),
		getRecentOtherInvoices(number, 8),
		getCompanyConfig(),
	]);
	if (!detail) notFound();

	// The most recent other invoices
	const others = recentOthers.map((i) => ({
		id: i.id,
		client: i.client,
		status: statusOf(i),
	}));

	return (
		<InvoiceDetailView
			detail={detail}
			others={others}
			canRecordPayment={hasPermission(user.roleKey, "invoices.edit")}
			canSendInvoice={hasPermission(user.roleKey, "invoices.send")}
			canOpenWorkOrders={canAccessRoute(user.roleKey, "/work-orders")}
			today={dayjs().format("YYYY-MM-DD")}
			company={settings.details}
			bank={settings.bank}
			footer={settings.terms.invoiceFooter}
		/>
	);
}
