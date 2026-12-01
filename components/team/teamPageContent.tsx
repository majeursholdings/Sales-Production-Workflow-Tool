"use client";

import { Suspense, useState } from "react";
import { Plus, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { ConfirmDialog } from "@/components/common/modal";
import PageTitle from "@/components/layout/pageTitle";
import { ROLE_LABELS } from "@/lib/roles";
import type { RoleMatrixRow } from "@/lib/rolePermissionMatrix";
import type { TeamMember } from "@/lib/team";
import {
	sendTeamPasswordResetAction,
	resendInviteAction,
	setTeamMemberActiveAction,
	unlockTeamMemberAction,
} from "@/app/(dashboard)/team/actions";
import AddPersonCard from "./addPersonCard";
import RolePermissionsCard from "./rolePermissionsCard";
import TeamDrawer from "./teamDrawer";
import TeamTable from "./teamTable";
import TeamTableSkeleton from "./teamTableSkeleton";
import { teamTitle } from "./teamTitle";

/**
 * The page title (with "Add person"), the add panel, the people table and the
 * permissions guide. The table and the panel share the member list, so they live together here.
 */
export default function TeamPageContent({
	initialMembers,
	roleMatrix,
	defaultHours,
	currentUserId,
	canCreateUsers,
}: {
	initialMembers: TeamMember[];
	roleMatrix: RoleMatrixRow[];
	defaultHours: number;
	currentUserId: string;
	canCreateUsers: boolean;
}) {
	const [prevInitialMembers, setPrevInitialMembers] = useState(initialMembers);
	const [members, setMembers] = useState(initialMembers);
	if (initialMembers !== prevInitialMembers) {
		setPrevInitialMembers(initialMembers);
		setMembers(initialMembers);
	}

	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<TeamMember | null>(null);
	const [toggling, setToggling] = useState<TeamMember | null>(null);
	const [unlocking, setUnlocking] = useState<TeamMember | null>(null);
	const [busy, setBusy] = useState(false);
	const [busyId, setBusyId] = useState<string | null>(null);

	const handleToggleActive = async () => {
		if (!toggling || busy) return;
		setBusy(true);
		const nextActive = !toggling.isActive;
		const result = await setTeamMemberActiveAction({
			userId: toggling.id,
			isActive: nextActive,
		});
		setBusy(false);

		if (!result.ok) {
			toast.error(result.message);
			return;
		}

		setMembers((prev) =>
			prev.map((m) => (m.id === toggling.id ? { ...m, isActive: nextActive } : m)),
		);
		toast.success(
			nextActive
				? `${toggling.fullName}'s access was restored.`
				: `${toggling.fullName}'s access was removed.`,
		);
		setToggling(null);
	};

	const handleSendReset = async (member: TeamMember) => {
		if (busyId) return;
		setBusyId(member.id);
		const result = await sendTeamPasswordResetAction(member.id);
		setBusyId(null);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		toast.success(`Password reset link sent to ${member.email}.`);
	};

	const handleUnlock = async () => {
		if (!unlocking || busy) return;
		setBusy(true);
		const result = await unlockTeamMemberAction(unlocking.id);
		setBusy(false);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}

		setMembers((prev) =>
			prev.map((m) => (m.id === unlocking.id ? { ...m, locked: false } : m)),
		);
		if (result.warning) {
			toast.warning(result.warning);
		} else {
			toast.success(
				`${unlocking.fullName} is unlocked. A sign-in link is on its way to ${unlocking.email}.`,
			);
		}
		setUnlocking(null);
	};

	const handleResendInvite = async (member: TeamMember) => {
		if (busyId) return;
		setBusyId(member.id);
		const result = await resendInviteAction(member.id);
		setBusyId(null);
		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setMembers((prev) =>
			prev.map((m) =>
				m.id === member.id
					? {
							...m,
							invitePending: true,
							inviteExpiresAt: result.data.inviteExpiresAt,
							inviteExpired: false,
						}
					: m,
			),
		);
		toast.success(`New invite sent to ${member.email}. The link works for 48 hours.`);
	};

	const firstName = toggling?.fullName.split(" ")[0] ?? "";

	return (
		<>
			<PageTitle
				{...teamTitle}
				actions={
					<Button
						variant="primary"
						onClick={() => setAdding((open) => !open)}
						aria-expanded={adding}
						disabled={!canCreateUsers}
						title={
							canCreateUsers
								? "Invite a new team member"
								: "Add SUPABASE_SECRET_KEY to .env.local to create accounts"
						}
					>
						<Plus />
						Add person
					</Button>
				}
			/>

			{!canCreateUsers && (
				<Card className="flex-row items-start gap-3 border-warning-line bg-warning-subtle">
					<ShieldAlert
						className="mt-0.5 size-5 shrink-0 text-warning-fg"
						aria-hidden="true"
					/>
					<div className="flex flex-col gap-1 text-small text-warning-fg">
						<strong className="font-bold">
							Server secret key needed to add new users
						</strong>
						<p>
							Add <code>SUPABASE_SECRET_KEY</code> to <code>.env.local</code> (from
							Supabase Dashboard → Project Settings → API Keys) to create accounts,
							send invites, and revoke sessions directly from here. You can still edit
							roles for existing users below.
						</p>
					</div>
				</Card>
			)}

			{adding && canCreateUsers && (
				<AddPersonCard
					defaultHours={defaultHours}
					onCancel={() => setAdding(false)}
					onAdded={(member, warning) => {
						setMembers((prev) => [...prev, member]);
						setAdding(false);
						if (warning) {
							toast.warning(warning);
						} else {
							const roleText = member.role
								? ROLE_LABELS[member.role]
								: "a team member";
							toast.success(
								member.staffId
									? `Invite sent to ${member.email} and added ${member.fullName} to Staff payroll (${roleText}).`
									: `Invite sent to ${member.email}. ${member.fullName} joins as ${roleText}.`,
							);
						}
					}}
				/>
			)}

			{/* the table keeps its search, filters and page in the URL, which needs Suspense on a static page */}
			<Suspense fallback={<TeamTableSkeleton />}>
				<TeamTable
					members={members}
					currentUserId={currentUserId}
					canManageAuth={canCreateUsers}
					busyId={busyId}
					onEdit={setEditing}
					onToggleActive={setToggling}
					onSendReset={handleSendReset}
					onUnlock={setUnlocking}
					onResendInvite={handleResendInvite}
				/>
			</Suspense>

			<RolePermissionsCard matrix={roleMatrix} />

			{editing && (
				<TeamDrawer
					key={editing.id}
					member={editing}
					onClose={() => setEditing(null)}
					onSaved={(saved) => {
						setMembers((prev) => prev.map((m) => (m.id === saved.id ? saved : m)));
						setEditing(null);
						toast.success(`${saved.fullName} updated.`);
					}}
				/>
			)}

			{unlocking && (
				<ConfirmDialog
					title={`Unlock ${unlocking.fullName}'s account?`}
					confirmLabel={busy ? "Unlocking…" : "Unlock and send link"}
					busy={busy}
					onCancel={() => setUnlocking(null)}
					onConfirm={handleUnlock}
				>
					{`Their account was locked after 5 incorrect passwords and signed out everywhere. We'll email ${unlocking.email} a one-time sign-in link (valid for 10 minutes). Once in, they'll be asked whether it was them, and if not, to set a stronger password.`}
				</ConfirmDialog>
			)}

			{toggling && (
				<ConfirmDialog
					title={
						toggling.isActive
							? `Remove ${toggling.fullName}'s access?`
							: `Restore ${toggling.fullName}'s access?`
					}
					confirmLabel={
						busy
							? "Saving…"
							: toggling.isActive
								? "Remove access"
								: "Restore access"
					}
					busy={busy}
					onCancel={() => setToggling(null)}
					onConfirm={handleToggleActive}
				>
					{toggling.isActive
						? `${firstName} is signed out straight away and can't sign in again. Quotes, invoices and notes they created keep their name.`
						: `${firstName} will be able to sign in again with their assigned role.`}
				</ConfirmDialog>
			)}
		</>
	);
}
