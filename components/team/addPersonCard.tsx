"use client";

import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import { nameFieldConfigs, nameRow } from "@/components/forms/nameFields";
import type { FormFieldConfig } from "@/components/forms/types";
import { TEAM_ROLES, TEAM_ROLE_DESCRIPTIONS, TEAM_ROLE_LABELS, type TeamRole } from "@/lib/roles";
import { DEFAULT_HOURS, NON_PRODUCTION_ROLES, PRODUCTION_ROLES, type StaffTeam } from "@/lib/staff";
import { suggestStaffForAppRole } from "@/lib/staffTeamLink";
import type { TeamMember } from "@/lib/team";
import { createTeamMemberAction } from "@/app/(dashboard)/team/actions";

type Values = {
	title: string;
	firstName: string;
	surname: string;
	email: string;
	role: TeamRole;
	addToStaff: boolean;
	staffPhone: string;
	staffTeam: StaffTeam;
	staffRole: string;
	staffSalary: string;
	staffHours: string;
	staffNotes: string;
};

const toNumber = (v: string) => Number(String(v).replace(/[^0-9.]/g, "")) || 0;
const hourlyRate = (salary: number, hours: number) =>
	hours > 0 ? Math.round((salary / hours) * 100) / 100 : 0;
const naira = (n: number) =>
	`₦${n.toLocaleString("en-NG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** The "Add a person" panel that opens under the page title. They get an email invite to set their own password. */
export default function AddPersonCard({
	defaultHours = DEFAULT_HOURS,
	onAdded,
	onCancel,
}: {
	defaultHours?: number;
	onAdded: (member: TeamMember, warning?: string) => void;
	onCancel: () => void;
}) {
	const [serverError, setServerError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);

	const initialAppRole: TeamRole = "customer_care";
	const initialStaffSuggestion = suggestStaffForAppRole(initialAppRole);

	const methods = useForm<Values>({
		mode: "onTouched",
		defaultValues: {
			title: "",
			firstName: "",
			surname: "",
			email: "",
			role: initialAppRole,
			addToStaff: false,
			staffPhone: "",
			staffTeam: initialStaffSuggestion.team,
			staffRole: initialStaffSuggestion.role,
			staffSalary: "",
			staffHours: String(defaultHours),
			staffNotes: "",
		},
	});

	const role = useWatch({ control: methods.control, name: "role" }) ?? initialAppRole;
	const addToStaff = Boolean(useWatch({ control: methods.control, name: "addToStaff" }));
	const staffTeam =
		useWatch({ control: methods.control, name: "staffTeam" }) ?? initialStaffSuggestion.team;
	const staffSalary = toNumber(useWatch({ control: methods.control, name: "staffSalary" }) ?? "");
	const staffHours = toNumber(useWatch({ control: methods.control, name: "staffHours" }) ?? "");
	const staffRate = hourlyRate(staffSalary, staffHours);

	const fields = useMemo<FormFieldConfig[]>(() => {
		const staffRoles = staffTeam === "Production" ? PRODUCTION_ROLES : NON_PRODUCTION_ROLES;
		const list: FormFieldConfig[] = [
			...nameFieldConfigs({ description: "As it should appear on quotes." }),
			{
				name: "email",
				type: "email",
				label: "Work email",
				placeholder: "name@majeursholdings.com",
				validation: validators.email(),
			},
			{
				name: "role",
				type: "select",
				label: "App role",
				defaultValue: initialAppRole,
				description: TEAM_ROLE_DESCRIPTIONS[role] ?? undefined,
				onValueChange: (next) => {
					const suggestion = suggestStaffForAppRole(next as TeamRole);
					methods.setValue("staffTeam", suggestion.team);
					methods.setValue("staffRole", suggestion.role);
				},
				options: TEAM_ROLES.map((value) => ({ label: TEAM_ROLE_LABELS[value], value })),
			},
			{
				name: "addToStaff",
				type: "checkbox",
				label: "Also add to Staff payroll",
				description:
					"Optional — include them in workshop labour or overhead payroll on the Staff page.",
				defaultValue: false,
			},
		];

		if (addToStaff) {
			list.push(
				{
					name: "staffPhone",
					type: "tel",
					label: "Phone number",
					placeholder: "8012345678",
					validation: validators.phone(),
				},
				{
					name: "staffTeam",
					type: "radio",
					label: "Payroll team",
					defaultValue: staffTeam,
					onValueChange: (next) => {
						const nextTeam = next as StaffTeam;
						const nextRoles =
							nextTeam === "Production" ? PRODUCTION_ROLES : NON_PRODUCTION_ROLES;
						const currentRole = methods.getValues("staffRole");
						if (!nextRoles.includes(currentRole)) {
							methods.setValue("staffRole", nextRoles[0], { shouldValidate: true });
						}
					},
					options: [
						{
							label: "Production: builds the furniture, charged by the hour on each piece",
							value: "Production",
						},
						{
							label: "Non-production: backend team, shared through the workshop overhead",
							value: "Non-production",
						},
					],
				},
				{
					name: "staffRole",
					type: "select",
					label: "Payroll role",
					defaultValue: staffRoles[0],
					options: staffRoles.map((r) => ({ label: r, value: r })),
				},
				{
					name: "staffSalary",
					type: "text",
					label: "Monthly salary (₦)",
					description: "Pay plus pension and allowances, per month",
					inputProps: { inputMode: "decimal" },
					validation: {
						required: "Monthly salary is required",
						validate: (v: string) => toNumber(v) > 0 || "Enter a salary above ₦0",
					},
				},
				{
					name: "staffHours",
					type: "text",
					label: "Hours per month",
					description:
						staffRate > 0
							? `Hourly rate: ${naira(staffRate)}/h (salary ÷ hours)`
							: `Usually ${defaultHours}: 8 hours, 5 days a week`,
					defaultValue: String(defaultHours),
					inputProps: { inputMode: "numeric" },
					validation: {
						required: "Hours are required",
						validate: (v: string) => {
							const n = toNumber(v);
							if (n <= 0) return "Enter the hours a month";
							if (n > 744) return "Hours per month cannot exceed 744";
							return true;
						},
					},
				},
				{
					name: "staffNotes",
					type: "textarea",
					label: "Payroll notes (optional)",
					placeholder: "e.g. Also covers deliveries on Saturdays",
					rows: 2,
					validation: validators.maxLength(2000, "Notes"),
				},
			);
		}

		return list;
	}, [role, addToStaff, staffTeam, staffRate, defaultHours, methods]);

	const handleSubmit = async (values: Values) => {
		if (submitting) return;
		setServerError(null);
		setSubmitting(true);

		const hoursValue = toNumber(values.staffHours);
		const result = await createTeamMemberAction({
			title: values.title,
			firstName: values.firstName,
			surname: values.surname,
			email: values.email,
			role: values.role,
			staff: values.addToStaff
				? {
						team: values.staffTeam,
						role: values.staffRole,
						phone: values.staffPhone.trim(),
						rate: hourlyRate(toNumber(values.staffSalary), hoursValue),
						hoursPerMonth: hoursValue,
						notes: values.staffNotes?.trim() ?? "",
					}
				: undefined,
		});
		setSubmitting(false);
		if (!result.ok) {
			setServerError(result.message);
			return;
		}
		onAdded(result.data, result.warning);
	};

	const rowPairs: [string, ...string[]][] = addToStaff
		? [nameRow(), ["staffSalary", "staffHours"]]
		: [nameRow()];

	return (
		<Card className="gap-4" aria-labelledby="add-person-title">
			<h2 id="add-person-title">Add a person</h2>

			{serverError && (
				<div
					role="alert"
					className="rounded-md border border-danger-line bg-danger-subtle px-3.5 py-2.5 text-small text-danger-fg"
				>
					{serverError}
				</div>
			)}

			<MainForm<Values>
				methods={methods}
				fields={fields}
				rowPairs={rowPairs}
				hideRequiredMarks
				isLoading={submitting}
				onSubmit={handleSubmit}
				footerSlot={
					<p className="text-small text-fg-tertiary">
						They get an email with a link to set their own password. The link works for
						48 hours. Sign-in codes go to their email by default; they can add an
						authenticator app later.
					</p>
				}
				renderFooter={({ canSubmit }) => (
					<div className="flex flex-wrap items-center gap-3">
						<Button type="submit" variant="primary" disabled={!canSubmit || submitting}>
							{submitting
								? "Sending…"
								: addToStaff
									? "Send invite & add to staff"
									: "Send invite"}
						</Button>
						<Button onClick={onCancel} disabled={submitting}>
							Cancel
						</Button>
					</div>
				)}
			/>
		</Card>
	);
}
