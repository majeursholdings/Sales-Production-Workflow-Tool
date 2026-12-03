import { isAppRole, teamRoleOf, type AppRole, type TeamRole } from "@/lib/roles";
import type { StaffMember, StaffTeam } from "@/lib/staff";
import type { StaffAccountStatus } from "@/lib/staffTeamLink";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

type LinkedAccountInfo = {
	status: StaffAccountStatus;
	/** As shown: MD, GM or another role. */
	role: TeamRole | null;
};

async function loadLinkedAccounts(userIds: string[]): Promise<Map<string, LinkedAccountInfo>> {
	const result = new Map<string, LinkedAccountInfo>();
	if (userIds.length === 0 || !hasAdminClient()) return result;

	const admin = createAdminClient();
	const [{ data: profiles }, { data: roles }, { data: invites }, { data: locks }] =
		await Promise.all([
			admin.from("profiles").select("id, email, is_active, job_title").in("id", userIds),
			admin.from("user_roles").select("user_id, role").in("user_id", userIds),
			admin.from("pending_invites").select("user_id").in("user_id", userIds),
			admin.from("login_attempts").select("email").not("account_locked_at", "is", null),
		]);

	const roleByUser = new Map<string, AppRole>();
	for (const r of roles ?? []) {
		if (isAppRole(r.role)) roleByUser.set(r.user_id as string, r.role);
	}
	const invitedSet = new Set((invites ?? []).map((i) => i.user_id as string));
	const lockedEmails = new Set((locks ?? []).map((l) => (l.email as string).toLowerCase()));

	for (const p of profiles ?? []) {
		const id = p.id as string;
		const email = ((p.email as string) ?? "").toLowerCase();
		const status: StaffAccountStatus = !p.is_active
			? "removed"
			: lockedEmails.has(email)
				? "locked"
				: invitedSet.has(id)
					? "invited"
					: "active";
		result.set(id, {
			status,
			role: roleByUser.has(id)
				? teamRoleOf(roleByUser.get(id)!, p.job_title as string | null)
				: null,
		});
	}

	return result;
}

export async function getStaff(): Promise<StaffMember[]> {
	const supabase = await createClient();
	const { data, error } = await supabase
		.from("staff_members")
		.select(
			"id, user_id, full_name, title, first_name, surname, role, team, phone, email, hourly_rate, hours_per_month, notes",
		)
		.eq("is_active", true)
		.order("team", { ascending: false })
		.order("full_name", { ascending: true });

	if (error) {
		throw new Error(`Failed to load staff: ${error.message}`);
	}

	const rows = data ?? [];
	const linkedIds = rows
		.map((r) => r.user_id as string | null)
		.filter((id): id is string => Boolean(id));
	const linkedAccounts = await loadLinkedAccounts(linkedIds);

	return rows.map((row) => {
		const userId = (row.user_id as string | null) ?? null;
		const linked = userId ? linkedAccounts.get(userId) : undefined;
		return {
			id: row.id,
			name: row.full_name,
			title: row.title ?? "",
			firstName: row.first_name ?? "",
			surname: row.surname ?? "",
			role: row.role,
			team: row.team as StaffTeam,
			phone: row.phone ?? "",
			email: row.email ?? "",
			rate: Number(row.hourly_rate),
			hoursPerMonth: Number(row.hours_per_month),
			notes: row.notes ?? "",
			userId,
			accountStatus: linked?.status ?? null,
			accountRole: linked?.role ?? null,
		};
	});
}
