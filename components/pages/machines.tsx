import PageWrapper from "@/components/layout/pageWrapper";
import MachinesPageContent, {
	type ArchivedMachine,
} from "@/components/machines/machinesPageContent";
import type { Machine } from "@/lib/machines";

export default function MachinesPage({
	machines,
	archivedMachines,
	today,
	seesCost,
	canRestore,
}: {
	machines: Machine[];
	archivedMachines: ArchivedMachine[];
	today: string;
	seesCost: boolean;
	canRestore: boolean;
}) {
	return (
		<PageWrapper>
			<MachinesPageContent
				machines={machines}
				archivedMachines={archivedMachines}
				today={today}
				seesCost={seesCost}
				canRestore={canRestore}
			/>
		</PageWrapper>
	);
}
