"use client";

import dayjs from "dayjs";
import { KeyRound, LockOpen, MailPlus, Pencil, UserCheck, UserMinus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/common/badge";
import { Avatar } from "@/components/common/card";
import {
	DataTable,
	ExportMenu,
	IconButton,
	TableState,
	TableToolbar,
	exportRows,
	useTableRows,
	type ColumnDef,
	type ExportColumn,
	type ExportFormat,
} from "@/components/tables";
import { TEAM_ROLE_LABELS, isSuperadminTitle, type TeamRole } from "@/lib/roles";
import type { TeamMember } from "@/lib/team";

/** The role filter groups roles the way the permissions guide does. */
const ROLE_GROUPS = [
	{ value: "lead", label: "MD & GM" },
	{ value: "accounting", label: "Accounting" },
	{ value: "care", label: "Customer care & sales" },
	{ value: "procurement", label: "Procurement" },
	{ value: "production", label: "Production lead" },
	{ value: "productionTeam", label: "Production team" },
] as const;

type RoleGroup = (typeof ROLE_GROUPS)[number]["value"];

const GROUP_OF: Record<TeamRole, RoleGroup> = {
	md: "lead",
	gm: "lead",
	accounting: "accounting",
	sales: "care",
	customer_care: "care",
	procurement: "procurement",
	production: "production",
	production_team: "productionTeam",
};

const ACTIVE = "Active";
const LOCKED = "Locked";
const INVITED = "Invited";
const REMOVED = "Access removed";

export type TeamRow = TeamMember & {
	roleLabel: string;
	roleGroup: RoleGroup | "none";
	status: typeof ACTIVE | typeof LOCKED | typeof INVITED | typeof REMOVED;
};

type Handlers = {
	currentUserId: string;
	canManageAuth: boolean;
	busyId: string | null;
	onEdit: (member: TeamMember) => void;
	onToggleActive: (member: TeamMember) => void;
	onSendReset: (member: TeamMember) => void;
	onUnlock: (member: TeamMember) => void;
	onResendInvite: (member: TeamMember) => void;
};

const statusOf = (m: TeamMember): TeamRow["status"] =>
	!m.isActive ? REMOVED : m.locked ? LOCKED : m.invitePending ? INVITED : ACTIVE;

const initialsOf = (name: string) =>
	name
		.split(/\s+/)
		.filter(Boolean)
		.map((word) => word[0])
		.join("")
		.slice(0, 2)
		.toUpperCase();

/** Columns for the people table. Called with no handlers by the loading skeleton, which only needs the headers. */
export function teamColumns(handlers?: Handlers): ColumnDef<TeamRow>[] {
	const {
		currentUserId = "",
		canManageAuth = true,
		busyId = null,
		onEdit,
		onToggleActive,
		onSendReset,
		onUnlock,
		onResendInvite,
	} = handlers ?? {};
	return [
		{
			key: "person",
			header: "Person",
			cell: (m) => (
				<span className="flex items-center gap-3">
					<Avatar
						src={m.avatarUrl}
						initials={initialsOf(m.fullName)}
						alt={m.fullName}
						className="bg-accent-subtle font-bold text-accent-fg"
					/>
					<span className="flex min-w-0 flex-col">
						<span className="font-bold text-fg">
							{m.fullName}
							{m.id === currentUserId && (
								<span className="ms-1.5 text-small font-normal text-fg-tertiary">
									(You)
								</span>
							)}
						</span>
						<span className="text-small wrap-anywhere text-fg-tertiary">{m.email}</span>
					</span>
				</span>
			),
		},
		{
			key: "role",
			header: "Role",
			cell: (m) =>
				m.role ? (
					<span className="flex flex-col">
						<span>{TEAM_ROLE_LABELS[m.role]}</span>
						{isSuperadminTitle(m.role) && (
							<span className="text-small text-fg-tertiary">
								Can manage people and roles
							</span>
						)}
						{m.staffId && m.staffRole && (
							<span className="text-small text-fg-tertiary">
								On payroll · {m.staffRole}
							</span>
						)}
					</span>
				) : (
					<Badge variant="danger">No role</Badge>
				),
		},
		{
			key: "status",
			header: "Status",
			cell: (m) => {
				const status = statusOf(m);
				return (
					<span className="flex flex-col items-start gap-0.5">
						<Badge
							variant={
								status === ACTIVE
									? "success"
									: status === LOCKED
										? "danger"
										: m.inviteExpired && status === INVITED
											? "warning"
											: "neutral"
							}
						>
							{status}
						</Badge>
						{status === LOCKED && (
							<span className="text-small text-fg-tertiary">
								Too many incorrect passwords
							</span>
						)}
						{status === INVITED && (
							<span className="text-small text-fg-tertiary">
								{m.inviteExpired
									? "Invite link expired — resend"
									: "Hasn't set a password yet"}
							</span>
						)}
					</span>
				);
			},
		},
		{
			key: "actions",
			header: <span className="sr-only">Actions</span>,
			className: "w-40 text-end",
			cell: (m) => {
				const rowBusy = busyId === m.id;
				const authDisabled = !canManageAuth || rowBusy;
				const missingKeyTitle = "Add SUPABASE_SECRET_KEY to .env.local to use this action";
				return (
					<span className="inline-flex items-center justify-end gap-1">
						{m.isActive && m.locked && (
							<IconButton
								aria-label={`Unlock ${m.fullName}'s account and email a sign-in link`}
								title={
									canManageAuth
										? "Unlock and email a sign-in link"
										: missingKeyTitle
								}
								disabled={authDisabled}
								onClick={() => onUnlock?.(m)}
							>
								<LockOpen aria-hidden="true" />
							</IconButton>
						)}
						{m.isActive && !m.locked && m.invitePending && (
							<IconButton
								aria-label={`Resend ${m.fullName}'s invite`}
								title={
									canManageAuth
										? "Resend invite (new 48-hour link)"
										: missingKeyTitle
								}
								disabled={authDisabled}
								onClick={() => onResendInvite?.(m)}
							>
								<MailPlus aria-hidden="true" />
							</IconButton>
						)}
						{m.isActive && !m.locked && !m.invitePending && (
							<IconButton
								aria-label={`Send password reset to ${m.fullName}`}
								title={
									canManageAuth ? "Send password reset email" : missingKeyTitle
								}
								disabled={authDisabled}
								onClick={() => onSendReset?.(m)}
							>
								<KeyRound aria-hidden="true" />
							</IconButton>
						)}
						<IconButton
							aria-label={`Edit ${m.fullName}'s role`}
							title="Edit"
							disabled={rowBusy}
							onClick={() => onEdit?.(m)}
						>
							<Pencil aria-hidden="true" />
						</IconButton>
						{m.id !== currentUserId ? (
							<IconButton
								danger={m.isActive}
								aria-label={
									m.isActive
										? `Remove ${m.fullName}'s access`
										: `Restore ${m.fullName}'s access`
								}
								title={m.isActive ? "Remove access" : "Restore access"}
								disabled={rowBusy}
								onClick={() => onToggleActive?.(m)}
							>
								{m.isActive ? (
									<UserMinus aria-hidden="true" />
								) : (
									<UserCheck aria-hidden="true" />
								)}
							</IconButton>
						) : (
							// keeps the icons lined up with the rows that have a third button
							<span aria-hidden="true" className="inline-block size-8" />
						)}
					</span>
				);
			},
		},
	];
}

const exportColumns: ExportColumn<TeamRow>[] = [
	{ header: "Name", value: (m) => m.fullName },
	{ header: "Email", value: (m) => m.email },
	{ header: "Role", value: (m) => m.roleLabel },
	{ header: "Status", value: (m) => m.status },
];

export default function TeamTable({
	members,
	currentUserId,
	canManageAuth,
	busyId,
	onEdit,
	onToggleActive,
	onSendReset,
	onUnlock,
	onResendInvite,
}: {
	members: TeamMember[];
} & Handlers) {
	const data: TeamRow[] = members.map((m) => ({
		...m,
		roleLabel: m.role ? TEAM_ROLE_LABELS[m.role] : "Unassigned",
		roleGroup: m.role ? GROUP_OF[m.role] : "none",
		status: statusOf(m),
	}));

	const { rows, pagination } = useTableRows({
		tableId: "team",
		data,
		searchFields: ["fullName", "email", "roleLabel"],
		filters: [
			{ paramKey: "role", field: "roleGroup" },
			{ paramKey: "status", field: "status" },
		],
		rowsPerPage: 10,
	});

	const exportPeople = async (format: ExportFormat) => {
		await exportRows(data, exportColumns, {
			format,
			filename: `team-${dayjs().format("YYYY-MM-DD")}`,
			title: "Team & access",
		});
		toast.success(`Exported ${data.length} people with their roles and status.`);
	};

	return (
		<DataTable
			tableId="team"
			columns={teamColumns({
				currentUserId,
				canManageAuth,
				busyId,
				onEdit,
				onToggleActive,
				onSendReset,
				onUnlock,
				onResendInvite,
			})}
			rows={rows}
			pagination={pagination}
			emptyMessage="No one matches your search. Try a different name or email."
			emptyState={
				members.length === 0 ? (
					<TableState
						kind="empty"
						title="No team accounts yet"
						description="People you add will appear here with their role and access."
					/>
				) : undefined
			}
			toolbar={
				<>
					<TableHead count={members.length} />
					<TableToolbar
						search={{ placeholder: "Name or email" }}
						filters={[
							{
								title: "Role",
								paramKey: "role",
								placeholder: "All roles",
								items: ROLE_GROUPS.map(({ value, label }) => ({ label, value })),
							},
							{
								title: "Status",
								paramKey: "status",
								items: [
									{ label: ACTIVE, value: ACTIVE },
									{ label: INVITED, value: INVITED },
									{ label: LOCKED, value: LOCKED },
									{ label: REMOVED, value: REMOVED },
								],
							},
						]}
						actions={
							<ExportMenu onExport={exportPeople} disabled={data.length === 0} />
						}
					/>
				</>
			}
		/>
	);
}

/** The "People" heading row at the top of the table's card. */
export function TableHead({ count }: { count?: number }) {
	return (
		<div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
			<h2 className="flex-1">People</h2>
			{count !== undefined && (
				<span className="text-small text-fg-tertiary">
					{count} {count === 1 ? "person" : "people"}
				</span>
			)}
		</div>
	);
}
