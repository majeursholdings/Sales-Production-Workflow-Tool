import type { Metadata } from "next";
import dayjs from "dayjs";
import { notFound } from "next/navigation";
import PageWrapper from "@/components/layout/pageWrapper";
import JobCardDetailView from "@/components/jobCards/jobCardDetailView";
import {
	getAssignablePeople,
	getJobCard,
	getJobCardPurchaseOrders,
	getPartOptions,
	getWorkshopPeople,
	ownWorkshopName,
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
	// The production team works on the job cards the lead assigned them to
	const assigned = card.assignees.some((a) => a.id === user.id);
	const canWork = canEdit || (hasPermission(user.roleKey, "work_orders.work") && assigned);
	const canViewPOs = hasPermission(user.roleKey, "purchase_orders.view");
	const canCreatePO = hasPermission(user.roleKey, "purchase_orders.edit");
	const [machines, people, partOptions, linkedOrders, assignable] = await Promise.all([
		canWork ? getWorkingMachines() : [],
		canEdit
			? getWorkshopPeople()
			: canWork
				? // They log their own time, under their payroll name
					ownWorkshopName(user.id, user.name).then((own) => [
						{ id: own.staffId ?? user.id, name: own.name },
					])
				: [],
		canEdit && !card.closed ? getPartOptions() : [],
		canViewPOs ? getJobCardPurchaseOrders(card.id) : [],
		canEdit && !card.closed ? getAssignablePeople() : [],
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
				assignable={assignable}
				viewer={{
					name: people.length === 1 && !canEdit ? people[0].name : user.name,
					canEdit,
					canWork,
					canOpenQuote: !!card.quote && canAccessRoute(user.roleKey, "/quotes"),
					canViewPOs,
					canCreatePO,
				}}
			/>
		</PageWrapper>
	);
}
