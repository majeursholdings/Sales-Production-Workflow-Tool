import type { Metadata } from "next";
import dayjs from "dayjs";
import MachinesPageView from "@/components/pages/machines";
import { getArchivedMachines, getMachines } from "@/lib/data/machines";
import { isOwnerAppRole } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = {
	title: "Machines",
};

export default async function MachinesPage() {
	const user = await requireRouteAccess("/machines");
	const canRestore = isOwnerAppRole(user.roleKey);
	const [machines, archivedMachines] = await Promise.all([
		getMachines(),
		canRestore ? getArchivedMachines() : Promise.resolve([]),
	]);
	return (
		<MachinesPageView
			machines={machines}
			archivedMachines={archivedMachines}
			today={dayjs().format("YYYY-MM-DD")}
			// Production sees what a machine does, not what it costs
			seesCost={user.roleKey !== "production"}
			canRestore={canRestore}
		/>
	);
}
