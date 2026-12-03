"use client";

import { Suspense, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { createMachineAction, restoreMachineAction } from "@/app/(dashboard)/machines/actions";
import { Button } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import OverviewCards from "@/components/common/overViewCard";
import PageTitle from "@/components/layout/pageTitle";
import { buildMachinesOverview, type Machine } from "@/lib/machines";
import MachineDrawer, { type MachineDetails } from "./machineDrawer";
import MachinesTable from "./machinesTable";
import MachinesTableSkeleton from "./machinesTableSkeleton";

export type ArchivedMachine = {
	id: string;
	name: string;
	serialNumber: string;
	location: string;
};

export const machinesTitle = {
	pageTitle: "Machines",
	pageDescription: "Every workshop machine with its photo, condition and maintenance history.",
};

/**
 * The page title (with "Add machine"), the overview cards and the table all
 * depend on the machine list, so they live together here.
 */
export default function MachinesPageContent({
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
	const router = useRouter();
	const [adding, setAdding] = useState(false);
	const [showArchived, setShowArchived] = useState(false);
	const [restoringId, setRestoringId] = useState<string | null>(null);

	const add = async (details: MachineDetails) => {
		const result = await createMachineAction(details);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setAdding(false);
		toast.success(`${details.name} added. Log its first service when it's done.`, {
			action: { label: "Open", onClick: () => router.push(`/machines/${result.data.id}`) },
		});
	};

	const restore = async (machine: ArchivedMachine) => {
		if (restoringId) return;
		setRestoringId(machine.id);
		const result = await restoreMachineAction(machine.id);
		setRestoringId(null);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		toast.success(`${machine.name} restored.`, {
			action: { label: "Open", onClick: () => router.push(`/machines/${machine.id}`) },
		});
	};

	return (
		<>
			<PageTitle
				{...machinesTitle}
				actions={
					<Button variant="primary" onClick={() => setAdding(true)}>
						<Plus aria-hidden="true" />
						Add machine
					</Button>
				}
			/>
			<OverviewCards
				aria-label="All machines overview"
				items={buildMachinesOverview(machines, today)}
			/>
			{/* the table keeps its search, filter and page in the URL, which needs Suspense */}
			<Suspense fallback={<MachinesTableSkeleton seesCost={seesCost} />}>
				<MachinesTable
					machines={machines}
					today={today}
					seesCost={seesCost}
					onAdd={() => setAdding(true)}
				/>
			</Suspense>

			{canRestore && archivedMachines.length > 0 && (
				<Card className="gap-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<div>
							<h2 className="text-h3">
								Archived machines ({archivedMachines.length})
							</h2>
							<p className="text-small text-fg-secondary">
								Taken off job cards while keeping historical hours and maintenance
								records intact.
							</p>
						</div>
						<Button size="sm" onClick={() => setShowArchived((s) => !s)}>
							{showArchived ? "Hide archived" : "Show archived"}
						</Button>
					</div>
					{showArchived && (
						<ul className="divide-y divide-line border-t border-line">
							{archivedMachines.map((m) => (
								<li
									key={m.id}
									className="flex flex-wrap items-center justify-between gap-3 py-3 text-body"
								>
									<span className="flex flex-col">
										<strong className="text-fg">{m.name}</strong>
										<span className="text-small text-fg-tertiary">
											{[m.serialNumber, m.location]
												.filter(Boolean)
												.join(" · ")}
										</span>
									</span>
									<Button
										size="sm"
										disabled={restoringId === m.id}
										onClick={() => restore(m)}
									>
										<RotateCcw aria-hidden="true" />
										{restoringId === m.id ? "Restoring…" : "Restore"}
									</Button>
								</li>
							))}
						</ul>
					)}
				</Card>
			)}

			{adding && (
				<MachineDrawer seesCost={seesCost} onSave={add} onClose={() => setAdding(false)} />
			)}
		</>
	);
}
