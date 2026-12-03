"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useForm, useWatch } from "react-hook-form";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import { Drawer } from "@/components/common/drawer";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import { nameFieldConfigs, nameRow } from "@/components/forms/nameFields";
import type { FormFieldConfig } from "@/components/forms/types";
import { TEAM_ROLES, TEAM_ROLE_DESCRIPTIONS, TEAM_ROLE_LABELS, type TeamRole } from "@/lib/roles";
import {
	DEFAULT_HOURS,
	NON_PRODUCTION_ROLES,
	PRODUCTION_ROLES,
	type StaffMember,
	type StaffTeam,
} from "@/lib/staff";
import { suggestAppRoleForStaff, type StaffAccountStatus } from "@/lib/staffTeamLink";
import { saveStaffMemberAction } from "@/app/(dashboard)/staff/actions";

type Values = {
	title: string;
	firstName: string;
	surname: string;
	phone: string;
	email: string;
	team: StaffTeam;
	role: string;
	salary: string;
	hours: string;
	notes: string;
	inviteToApp: boolean;
	appRole: TeamRole;
};

const toNumber = (v: string) => Number(String(v).replace(/[^0-9.]/g, "")) || 0;

/** Hourly rate from a monthly salary, to the kobo (the database keeps 2 decimals). */
const hourlyRate = (salary: number, hours: number) =>
	hours > 0 ? Math.round((salary / hours) * 100) / 100 : 0;

const naira = (n: number) =>
	`₦${n.toLocaleString("en-NG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const ACCOUNT_STATUS_BADGE: Record<
	StaffAccountStatus,
	{ label: string; variant: "success" | "danger" | "neutral" }
> = {
	active: { label: "App access active", variant: "success" },
	invited: { label: "Invite pending", variant: "neutral" },
	locked: { label: "Account locked", variant: "danger" },
	removed: { label: "App access removed", variant: "neutral" },
};

/** Add a staff member, or edit one (their team can't change once they're added). */
export default function StaffDrawer({
	person,
	defaultTeam,
	defaultHours = DEFAULT_HOURS,
	canInviteUsers = false,
	onSaved,
	onRemove,
	onClose,
}: {
	/** The person being edited; leave out to add someone. */
	person?: StaffMember;
	/** The team an added person starts in. */
	defaultTeam: StaffTeam;
	/** Default monthly hours from workshop overhead settings. */
	defaultHours?: number;
	/** True for MD/GM when server admin credentials are available. */
	canInviteUsers?: boolean;
	onSaved: (person: StaffMember, options: { invited: boolean; warning?: string }) => void;
	onRemove?: () => void;
	onClose: () => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	const [serverError, setServerError] = useState<string | null>(null);

	const initialTeam = person?.team ?? defaultTeam;
	const initialRoles = initialTeam === "Production" ? PRODUCTION_ROLES : NON_PRODUCTION_ROLES;
	const initialRole = person?.role ?? initialRoles[0];
	const isLinked = Boolean(person?.userId);

	const methods = useForm<Values>({
		mode: "onTouched",
		defaultValues: {
			title: person?.title ?? "",
			firstName: person?.firstName ?? "",
			surname: person?.surname ?? "",
			phone: person?.phone ?? "",
			email: person?.email ?? "",
			team: initialTeam,
			role: initialRole,
			salary: person
				? Math.round(person.rate * person.hoursPerMonth).toLocaleString("en-NG")
				: "",
			hours: String(person?.hoursPerMonth ?? defaultHours),
			notes: person?.notes ?? "",
			inviteToApp: false,
			appRole: suggestAppRoleForStaff(initialRole, initialTeam),
		},
	});
	const team = useWatch({ control: methods.control, name: "team" }) ?? initialTeam;
	const salary = toNumber(useWatch({ control: methods.control, name: "salary" }) ?? "");
	const hours = toNumber(useWatch({ control: methods.control, name: "hours" }) ?? "");
	const inviteToApp = Boolean(useWatch({ control: methods.control, name: "inviteToApp" }));
	const selectedAppRole =
		useWatch({ control: methods.control, name: "appRole" }) ??
		suggestAppRoleForStaff(initialRole, initialTeam);
	const rate = hourlyRate(salary, hours);

	const fields = useMemo<FormFieldConfig[]>(() => {
		const baseRoles = team === "Production" ? PRODUCTION_ROLES : NON_PRODUCTION_ROLES;
		const roles =
			person && person.team === team && !baseRoles.includes(person.role)
				? [person.role, ...baseRoles]
				: baseRoles;
		const list: FormFieldConfig[] = [
			...nameFieldConfigs({
				defaults: person,
				description: "As on payroll.",
			}),
			{
				name: "phone",
				type: "tel",
				label: "Phone number",
				placeholder: "8012345678",
				defaultValue: person?.phone ?? "",
				validation: validators.phone(),
			},
			{
				name: "email",
				type: "email",
				label: "Email",
				placeholder: "name@majeursholdings.com",
				disabled: isLinked,
				description: isLinked ? "Linked to their Quote Automation Tool login." : undefined,
				defaultValue: person?.email ?? "",
				validation: validators.email(),
			},
			{
				name: "team",
				type: "radio",
				label: "Team",
				disabled: !!person,
				defaultValue: initialTeam,
				description: person
					? "A person's team can't be changed. Remove and re-add them to move teams."
					: undefined,
				onValueChange: (next) => {
					const nextTeam = next as StaffTeam;
					const nextRoles =
						nextTeam === "Production" ? PRODUCTION_ROLES : NON_PRODUCTION_ROLES;
					const currentRole = methods.getValues("role");
					const nextRole = nextRoles.includes(currentRole) ? currentRole : nextRoles[0];
					if (nextRole !== currentRole) {
						methods.setValue("role", nextRole, { shouldValidate: true });
					}
					methods.setValue("appRole", suggestAppRoleForStaff(nextRole, nextTeam));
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
				name: "role",
				type: "select",
				label: "Role",
				defaultValue: person && person.team === team ? person.role : roles[0],
				onValueChange: (nextRole) => {
					methods.setValue("appRole", suggestAppRoleForStaff(nextRole, team));
				},
				options: roles.map((r) => ({ label: r, value: r })),
			},
			{
				name: "salary",
				type: "text",
				label: "Monthly salary (₦)",
				description: "Pay plus pension and allowances, per month",
				// Stored as an hourly rate, so rebuild the salary from it (to the nearest naira)
				defaultValue: person
					? Math.round(person.rate * person.hoursPerMonth).toLocaleString("en-NG")
					: "",
				inputProps: { inputMode: "decimal" },
				validation: {
					required: "Monthly salary is required",
					validate: (v: string) => toNumber(v) > 0 || "Enter a salary above ₦0",
				},
			},
			{
				name: "hours",
				type: "text",
				label: "Hours per month",
				description:
					rate > 0
						? `Hourly rate: ${naira(rate)}/h (salary ÷ hours)`
						: `Usually ${defaultHours}: 8 hours, 5 days a week`,
				defaultValue: String(person?.hoursPerMonth ?? defaultHours),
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
				name: "notes",
				type: "textarea",
				label: "Notes (optional)",
				placeholder: "e.g. Also covers deliveries on Saturdays",
				defaultValue: person?.notes ?? "",
				rows: 3,
				validation: validators.maxLength(2000, "Notes"),
			},
		];

		if (!isLinked && canInviteUsers) {
			list.push({
				name: "inviteToApp",
				type: "checkbox",
				label: "Also invite to Quote Automation Tool",
				description:
					"Optional — leave unchecked for workshop or support staff who don't need a login.",
				defaultValue: false,
			});
			if (inviteToApp) {
				list.push({
					name: "appRole",
					type: "select",
					label: "App role",
					defaultValue: selectedAppRole,
					description: TEAM_ROLE_DESCRIPTIONS[selectedAppRole],
					options: TEAM_ROLES.map((r) => ({ label: TEAM_ROLE_LABELS[r], value: r })),
				});
			}
		}

		return list;
	}, [
		team,
		person,
		initialTeam,
		defaultHours,
		rate,
		methods,
		isLinked,
		canInviteUsers,
		inviteToApp,
		selectedAppRole,
	]);

	const handleSubmit = async (v: Values) => {
		if (submitting) return;
		setServerError(null);
		setSubmitting(true);

		const hoursValue = toNumber(v.hours);
		const shouldInvite = !isLinked && canInviteUsers && Boolean(v.inviteToApp);
		const result = await saveStaffMemberAction({
			id: person?.id,
			title: v.title ?? "",
			firstName: v.firstName.trim(),
			surname: v.surname.trim(),
			role: v.role,
			team: person?.team ?? v.team,
			phone: v.phone.trim(),
			email: v.email.trim(),
			rate: hourlyRate(toNumber(v.salary), hoursValue),
			hoursPerMonth: hoursValue,
			notes: v.notes?.trim() ?? "",
			inviteToApp: shouldInvite,
			appRole: shouldInvite ? v.appRole : undefined,
		});

		setSubmitting(false);

		if (!result.ok) {
			setServerError(result.message);
			return;
		}

		onSaved(result.data, { invited: shouldInvite, warning: result.warning });
	};

	const linkedBadge = person?.accountStatus ? ACCOUNT_STATUS_BADGE[person.accountStatus] : null;

	return (
		<Drawer
			title={person ? `Edit ${person.name}` : "Add staff member"}
			description="A new rate applies to new quotes from today. Quotes already sent keep the rate they were built with."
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

			{isLinked && (
				<div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-subtle px-3.5 py-2.5 text-small">
					<div className="flex flex-wrap items-center gap-2">
						{linkedBadge && (
							<Badge variant={linkedBadge.variant}>{linkedBadge.label}</Badge>
						)}
						{person?.accountRole && (
							<span className="text-fg-secondary">
								{TEAM_ROLE_LABELS[person.accountRole]}
							</span>
						)}
					</div>
					{canInviteUsers && (
						<Link href="/team" className="font-bold text-fg hover:underline">
							Manage in Team &amp; access
						</Link>
					)}
				</div>
			)}

			<MainForm<Values>
				methods={methods}
				fields={fields}
				rowPairs={[nameRow(), ["phone", "email"], ["salary", "hours"]]}
				hideRequiredMarks
				isLoading={submitting}
				onSubmit={handleSubmit}
				renderFooter={({ canSubmit }) => (
					<div className="flex flex-wrap items-center gap-3">
						{onRemove && (
							<Button variant="danger" onClick={onRemove} disabled={submitting}>
								Remove from staff
							</Button>
						)}
						<span className="flex-1" />
						<Button onClick={onClose} disabled={submitting}>
							Cancel
						</Button>
						<Button type="submit" variant="primary" disabled={!canSubmit || submitting}>
							{submitting
								? person
									? "Saving…"
									: "Adding…"
								: inviteToApp && !isLinked
									? person
										? "Save & send invite"
										: "Add staff & send invite"
									: person
										? "Save changes"
										: "Add staff member"}
						</Button>
					</div>
				)}
			/>
		</Drawer>
	);
}
