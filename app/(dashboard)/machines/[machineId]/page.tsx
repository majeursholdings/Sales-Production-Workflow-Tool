import type { Metadata } from "next";
import dayjs from "dayjs";
import { notFound } from "next/navigation";
import PageWrapper from "@/components/layout/pageWrapper";
import MachineDetailView from "@/components/machines/machineDetailView";
import { getMachine } from "@/lib/data/machines";
import { isOwnerAppRole } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export async function generateMetadata({
	params,
}: PageProps<"/machines/[machineId]">): Promise<Metadata> {
	const { machineId } = await params;
	const machine = await getMachine(machineId).catch(() => null);
	return { title: machine ? `${machine.name} — Machines` : "Machine" };
}

export default async function MachinePage({ params }: PageProps<"/machines/[machineId]">) {
	const user = await requireRouteAccess("/machines");
	const { machineId } = await params;
	const machine = await getMachine(machineId);
	if (!machine) notFound();
	return (
		<PageWrapper>
			<MachineDetailView
				// a different machine is a fresh page, with its own drawers closed
				key={machine.id}
				machine={machine}
				today={dayjs().format("YYYY-MM-DD")}
				viewer={{
					name: user.name,
					seesCost: user.roleKey !== "production",
					canDelete: isOwnerAppRole(user.roleKey),
				}}
			/>
		</PageWrapper>
	);
}
