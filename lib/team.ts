import dayjs from "dayjs";
import {
	APP_PERMISSIONS,
	isAppRole,
	teamRoleOf,
	type AppPermission,
	type AppRole,
	type TeamRole,
} from "@/lib/roles";
import { buildRoleMatrix, type RoleMatrixRow } from "@/lib/rolePermissionMatrix";
import { requireOwner } from "@/lib/session";
import type { StaffTeam } from "@/lib/staff";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

export type TeamMember = {
	id: string;
	/** First name and surname written out. */
	fullName: string;
	title: string;
	firstName: string;
	surname: string;
	email: string;
	phone: string;
	avatarUrl: string;
	/** As picked and shown: MD, GM (both superadmin) or another role. */
	role: TeamRole | null;
	isActive: boolean;
	/** Locked after 5 wrong passwords: only a superadmin (MD or GM) can unlock it. */
	locked: boolean;
	/** Invited and hasn't set a password yet. */
	invitePending: boolean;
	/** ISO timestamp when the current pending invite link expires, or null. */
	inviteExpiresAt: string | null;
	/** True when the pending invite link is past its 48-hour expiry. */
	inviteExpired: boolean;
	/** Linked active staff_members row id, or null if not on workshop payroll. */
	staffId: string | null;
	/** Payroll team for the linked staff record, or null. */
	staffTeam: StaffTeam | null;
	/** Payroll role for the linked staff record, or null. */
	staffRole: string | null;
	createdAt: string;
};

const PERMISSION_SET = new Set<string>(APP_PERMISSIONS);

function isAppPermission(value: unknown): value is AppPermission {
	return typeof value === "string" && PERMISSION_SET.has(value);
}

/** People who haven't accepted their invite yet (pending_invites is service-role only). */
async function pendingInviteMap(): Promise<Map<string, string>> {
	if (!hasAdminClient()) return new Map();
	const { data, error } = await createAdminClient()
		.from("pending_invites")
		.select("user_id, expires_at");
	if (error) {
		console.error("Failed to load pending invites:", error.message);
		return new Map();
	}
	return new Map((data ?? []).map((row) => [row.user_id as string, row.expires_at as string]));
}

/** Emails whose accounts are locked (login_attempts is service-role only). */
async function lockedEmails(): Promise<Set<string>> {
	if (!hasAdminClient()) return new Set();
	const { data, error } = await createAdminClient()
		.from("login_attempts")
		.select("email")
		.not("account_locked_at", "is", null);
	if (error) {
		console.error("Failed to load locked accounts:", error.message);
		return new Set();
	}
	return new Set((data ?? []).map((row) => (row.email as string).toLowerCase()));
}

export async function getTeamMembers(): Promise<TeamMember[]> {
	await requireOwner();
	const supabase = await createClient();

	const [
		{ data: profiles, error: profilesError },
		{ data: roles, error: rolesError },
		{ data: staffRows, error: staffError },
		locked,
		invited,
	] = await Promise.all([
		supabase
			.from("profiles")
			.select(
				"id, full_name, title, first_name, surname, email, phone, avatar_url, is_active, job_title, created_at",
			)
			.order("created_at", { ascending: true }),
		supabase.from("user_roles").select("user_id, role"),
		supabase
			.from("staff_members")
			.select("id, user_id, team, role")
			.eq("is_active", true)
			.not("user_id", "is", null),
		lockedEmails(),
		pendingInviteMap(),
	]);

	if (profilesError) {
		throw new Error(`Failed to load team profiles: ${profilesError.message}`);
	}
	if (rolesError) {
		throw new Error(`Failed to load user roles: ${rolesError.message}`);
	}
	if (staffError) {
		console.error("Failed to load linked staff records:", staffError.message);
	}

	const roleByUser = new Map<string, AppRole>();
	for (const row of roles ?? []) {
		if (isAppRole(row.role)) {
			roleByUser.set(row.user_id, row.role);
		}
	}

	const staffByUser = new Map<string, { id: string; team: StaffTeam; role: string }>();
	for (const row of staffRows ?? []) {
		if (row.user_id) {
			staffByUser.set(row.user_id as string, {
				id: row.id as string,
				team: row.team as StaffTeam,
				role: row.role as string,
			});
		}
	}

	const now = dayjs();
	return (profiles ?? []).map((p) => {
		const inviteExpiresAt = invited.get(p.id) ?? null;
		const linkedStaff = staffByUser.get(p.id);
		return {
			id: p.id,
			fullName: p.full_name,
			title: p.title ?? "",
			firstName: p.first_name ?? "",
			surname: p.surname ?? "",
			email: p.email,
			phone: p.phone ?? "",
			avatarUrl: p.avatar_url ?? "",
			role: roleByUser.has(p.id)
				? teamRoleOf(roleByUser.get(p.id)!, p.job_title as string | null)
				: null,
			isActive: p.is_active,
			locked: locked.has((p.email ?? "").toLowerCase()),
			invitePending: inviteExpiresAt !== null,
			inviteExpiresAt,
			inviteExpired: Boolean(inviteExpiresAt && dayjs(inviteExpiresAt).isBefore(now)),
			staffId: linkedStaff?.id ?? null,
			staffTeam: linkedStaff?.team ?? null,
			staffRole: linkedStaff?.role ?? null,
			createdAt: p.created_at,
		};
	});
}

/** Loads the live role-permission matrix from `public.role_permissions`. */
export async function getRolePermissionMatrix(): Promise<RoleMatrixRow[]> {
	await requireOwner();
	const supabase = await createClient();
	const { data, error } = await supabase.from("role_permissions").select("role, permission");
	if (error) {
		throw new Error(`Failed to load role permissions: ${error.message}`);
	}

	const byRole: Partial<Record<AppRole, Set<AppPermission>>> = {};
	for (const row of data ?? []) {
		if (!isAppRole(row.role) || !isAppPermission(row.permission)) continue;
		const set = byRole[row.role] ?? new Set<AppPermission>();
		set.add(row.permission);
		byRole[row.role] = set;
	}

	return buildRoleMatrix(byRole);
}
