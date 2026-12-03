"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import { nameFieldConfigs, nameRow } from "@/components/forms/nameFields";
import type { FormFieldConfig } from "@/components/forms/types";
import { TEAM_ROLES, TEAM_ROLE_DESCRIPTIONS, TEAM_ROLE_LABELS, type TeamRole } from "@/lib/roles";
import type { TeamMember } from "@/lib/team";
import { updateTeamMemberAction } from "@/app/(dashboard)/team/actions";

type Values = {
	title: string;
	firstName: string;
	surname: string;
	email: string;
	phone: string;
	role: TeamRole;
};

/** Edit a person's name, phone and role. (New people are added with an invite: addPersonCard.) */
export default function TeamDrawer({
	member,
	onSaved,
	onClose,
}: {
	member: TeamMember;
	onSaved: (saved: TeamMember) => void;
	onClose: () => void;
}) {
	const [serverError, setServerError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);

	const methods = useForm<Values>({
		mode: "onTouched",
		defaultValues: {
			title: member?.title ?? "",
			firstName: member?.firstName ?? "",
			surname: member?.surname ?? "",
			email: member?.email ?? "",
			phone: member?.phone ?? "",
			role: member?.role ?? "sales",
		},
	});

	const selectedRole = useWatch({ control: methods.control, name: "role" }) ?? "sales";

	const fields = useMemo<FormFieldConfig[]>(() => {
		const base: FormFieldConfig[] = [
			...nameFieldConfigs({
				defaults: {
					title: member?.title,
					firstName: member?.firstName,
					surname: member?.surname,
				},
			}),
			{
				name: "email",
				type: "email",
				label: "Work email",
				placeholder: "name@majeursholdings.com",
				disabled: true,
				defaultValue: member.email,
				description: "Email addresses are managed through authentication.",
				validation: validators.email(),
			},
			{
				name: "phone",
				type: "tel",
				label: "Phone number (optional)",
				placeholder: "+234 803 000 0000",
				defaultValue: member.phone,
				validation: validators.maxLength(40, "Phone number"),
			},
			{
				name: "role",
				type: "select",
				label: "Role",
				defaultValue: member.role ?? "sales",
				description: TEAM_ROLE_DESCRIPTIONS[selectedRole],
				options: TEAM_ROLES.map((role) => ({
					label: TEAM_ROLE_LABELS[role],
					value: role,
				})),
			},
		];

		return base;
	}, [member, selectedRole]);

	const handleSubmit = async (values: Values) => {
		setServerError(null);
		setSubmitting(true);

		const result = await updateTeamMemberAction({
			userId: member.id,
			title: values.title ?? "",
			firstName: values.firstName,
			surname: values.surname,
			phone: values.phone,
			role: values.role,
		});

		setSubmitting(false);

		if (!result.ok) {
			setServerError(result.message);
			return;
		}

		onSaved(result.data);
	};

	return (
		<Drawer
			title={`Edit ${member.fullName}`}
			description="Changing a role updates what pages and actions they can access."
			onClose={onClose}
		>
			{serverError && (
				<div
					role="alert"
					className="mb-4 rounded-md border border-danger-line bg-danger-subtle px-3.5 py-2.5 text-small text-danger-fg"
				>
					{serverError}
				</div>
			)}

			{member.staffId && member.staffRole && (
				<div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-subtle px-3.5 py-2.5 text-small text-fg-secondary">
					<span>
						Linked to Staff payroll as{" "}
						<strong className="text-fg">{member.staffRole}</strong>
						{member.staffTeam ? ` (${member.staffTeam})` : ""}. Name and phone stay in
						sync.
					</span>
					<Link href="/staff" className="font-bold text-fg hover:underline">
						View on Staff
					</Link>
				</div>
			)}

			<MainForm<Values>
				methods={methods}
				fields={fields}
				rowPairs={[nameRow()]}
				hideRequiredMarks
				isLoading={submitting}
				onSubmit={handleSubmit}
				renderFooter={({ canSubmit }) => (
					<div className="flex flex-wrap items-center justify-end gap-3">
						<Button onClick={onClose} disabled={submitting}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" disabled={!canSubmit || submitting}>
							{submitting ? "Saving…" : "Save changes"}
						</Button>
					</div>
				)}
			/>
		</Drawer>
	);
}
