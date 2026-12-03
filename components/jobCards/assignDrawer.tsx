"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import MainForm from "@/components/forms";
import type { FormFieldConfig } from "@/components/forms/types";
import type { JobCard, JobCardAssignee } from "@/lib/jobCards";

type Values = { people: string[] };

/**
 * The production lead picks who on the production team works on this job card.
 * Only they (and the lead) can log time, finish steps, record redos and pick parts on it.
 */
export default function AssignDrawer({
	card,
	people,
	onSave,
	onClose,
}: {
	card: JobCard;
	/** Active production team accounts. */
	people: JobCardAssignee[];
	onSave: (userIds: string[]) => void | Promise<void>;
	onClose: () => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	const methods = useForm<Values>({
		mode: "onTouched",
		defaultValues: { people: card.assignees.map((a) => a.id) },
	});

	const fields: FormFieldConfig[] = [
		{
			name: "people",
			type: "multiselect",
			label: "Production team",
			placeholder: "Nobody assigned",
			description: people.length
				? "They're notified, and can update this job card: log time, finish steps, record redos and pick parts."
				: "Nobody has the Production team role yet. Add them in Team & access.",
			options: people.map((p) => ({ label: p.name, value: p.id })),
		},
	];

	return (
		<Drawer
			title="Assign people"
			description={`${card.id} · ${card.client}`}
			onClose={() => {
				if (!submitting) onClose();
			}}
		>
			<MainForm<Values>
				methods={methods}
				fields={fields}
				isLoading={submitting}
				hideRequiredMarks
				requireValidToSubmit={false}
				onSubmit={async (v) => {
					setSubmitting(true);
					try {
						await onSave(v.people ?? []);
					} finally {
						setSubmitting(false);
					}
				}}
				renderFooter={({ isLoading }) => (
					<div className="flex flex-wrap items-center justify-end gap-3">
						<Button onClick={onClose} disabled={isLoading}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" disabled={isLoading}>
							{isLoading ? "Saving…" : "Save"}
						</Button>
					</div>
				)}
			/>
		</Drawer>
	);
}
