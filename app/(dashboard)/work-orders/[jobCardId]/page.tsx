import type { Metadata } from "next";
import dayjs from "dayjs";
import { notFound } from "next/navigation";
import PageWrapper from "@/components/layout/pageWrapper";
import JobCardDetailView from "@/components/jobCards/jobCardDetailView";
import {
	getJobCard,
	getJobCardPurchaseOrders,
	getPartOptions,
	getWorkshopPeople,
} from "@/lib/data/jobCards";
import { getWorkingMachines } from "@/lib/data/machines";
import { canAccessRoute, hasPermission } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export async function generateMetadata({
	params,
}: PageProps<"/work-orders/[jobCardId]">): Promise<Metadata> {
	const { jobCardId } = await params;
	const number = decodeURIComponent(jobCardId);
	const card = await getJobCard(number).catch(() => null);
	return { title: card ? `${card.id} · ${card.client}` : number };
}

export default async function JobCardPage({ params }: PageProps<"/work-orders/[jobCardId]">) {
	const user = await requireRouteAccess("/work-orders");
	const { jobCardId } = await params;
	const card = await getJobCard(decodeURIComponent(jobCardId));
	if (!card) notFound();
	const canEdit = hasPermission(user.roleKey, "work_orders.edit_status");
	const canViewPOs = hasPermission(user.roleKey, "purchase_orders.view");
	const canCreatePO = hasPermission(user.roleKey, "purchase_orders.edit");
	const [machines, people, partOptions, linkedOrders] = await Promise.all([
		canEdit ? getWorkingMachines() : [],
		canEdit ? getWorkshopPeople() : [],
		canEdit && !card.closed ? getPartOptions() : [],
		canViewPOs ? getJobCardPurchaseOrders(card.id) : [],
	]);
	return (
		<PageWrapper>
			<JobCardDetailView
				// a different job card is a fresh page, with its own drawers closed
				key={card.id}
				card={card}
				today={dayjs().format("YYYY-MM-DD")}
				machines={machines}
				people={people}
				partOptions={partOptions}
				linkedOrders={linkedOrders}
				viewer={{
					name: user.name,
					canEdit,
					canOpenQuote: !!card.quote && canAccessRoute(user.roleKey, "/quotes"),
					canViewPOs,
					canCreatePO,
				}}
			/>
		</PageWrapper>
	);
}
