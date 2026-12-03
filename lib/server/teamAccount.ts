import { exactIMatch } from "@/lib/likePattern";
import dayjs from "dayjs";
import { sendInvite } from "@/lib/invites";
import { joinName } from "@/lib/names";
import { TEAM_ROLE_LABELS, accessFor, isAppRole, teamRoleOf, type TeamRole } from "@/lib/roles";
import type { SessionUser } from "@/lib/session";
import type { StaffAccountStatus } from "@/lib/staffTeamLink";
import type { TeamMember } from "@/lib/team";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

/**
 * Shared server-only helpers for linking /team accounts and /staff payroll records.
 * Deliberately not a "use server" file: callers must verify authorization first.
 */

export async function writeUserAuditLog(params: {
	actorId: string;
	action: string;
	entityId: string;
	oldValues?: Record<string, unknown> | null;
	newValues?: Record<string, unknown> | null;
}) {
	const supabase = await createClient();
	const { error } = await supabase.from("audit_logs").insert({
		actor_id: params.actorId,
		action: params.action,
		entity_type: "user",
		entity_id: params.entityId,
		old_values: params.oldValues ?? null,
		new_values: params.newValues ?? null,
	});
	if (error) {
		console.error(`Failed to write audit log (${params.action}):`, error.message);
	}
}

export type ProvisionAccountResult =
	{ ok: true; member: TeamMember; warning?: string } | { ok: false; message: string };

/**
 * Creates a passwordless Supabase Auth account, upserts profiles & user_roles,
 * writes the audit log, and sends the Quote Automation Tool invite email.
 * Rolls back the auth user if profile or role setup fails.
 */
export async function provisionInvitedAccount(input: {
	actor: SessionUser;
	title: string;
	firstName: string;
	surname: string;
	email: string;
	phone: string;
	/** What was picked: MD, GM or another role. */
	role: TeamRole;
}): Promise<ProvisionAccountResult> {
	if (!hasAdminClient()) {
		return {
			ok: false,
			message:
				"Add SUPABASE_SECRET_KEY to your server environment (.env.local) before creating accounts.",
		};
	}

	const { actor, title, firstName, surname, email, phone, role: teamRole } = input;
	const { role, jobTitle } = accessFor(teamRole);
	const fullName = joinName({ firstName, surname });
	const admin = createAdminClient();

	const { data, error } = await admin.auth.admin.createUser({
		email,
		email_confirm: true,
		user_metadata: { full_name: fullName, phone },
		app_metadata: { role },
	});
	if (error || !data.user) {
		const isDuplicate =
			error?.code === "email_exists" ||
			/already\s+(been\s+)?registered|already\s+exists/i.test(error?.message ?? "");
		return {
			ok: false,
			message: isDuplicate
				? `An account with ${email} already exists.`
				: (error?.message ?? "Could not create the account."),
		};
	}

	const userId = data.user.id;
	const createdAt = data.user.created_at ?? new Date().toISOString();

	const { error: profileError } = await admin.from("profiles").upsert(
		{
			id: userId,
			full_name: fullName,
			title,
			first_name: firstName,
			surname,
			email,
			phone,
			is_active: true,
			job_title: jobTitle,
			// Email codes are everyone's default two-step
			two_step_email: true,
		},
		{ onConflict: "id" },
	);
	if (profileError) {
		await admin.auth.admin.deleteUser(userId);
		return { ok: false, message: profileError.message };
	}

	const { error: roleError } = await admin.from("user_roles").upsert(
		{
			user_id: userId,
			role,
			assigned_by: actor.id,
		},
		{ onConflict: "user_id" },
	);
	if (roleError) {
		await admin.auth.admin.deleteUser(userId);
		return { ok: false, message: roleError.message };
	}

	const sent = await sendInvite(userId, email, fullName, {
		ensurePending: true,
		invitedBy: { name: actor.name, role: actor.role },
		assignedRole: TEAM_ROLE_LABELS[teamRole],
	});

	await writeUserAuditLog({
		actorId: actor.id,
		action: "user.created",
		entityId: userId,
		newValues: {
			title,
			first_name: firstName,
			surname,
			full_name: fullName,
			email,
			phone,
			role,
			job_title: jobTitle,
			invite_sent: sent.ok,
		},
	});

	const inviteExpiresAt = sent.ok ? sent.expiresAt : (sent.expiresAt ?? null);
	const member: TeamMember = {
		id: userId,
		fullName,
		title,
		firstName,
		surname,
		email,
		phone,
		avatarUrl: "",
		role: teamRole,
		isActive: true,
		locked: false,
		invitePending: inviteExpiresAt !== null,
		inviteExpiresAt,
		inviteExpired: Boolean(inviteExpiresAt && dayjs(inviteExpiresAt).isBefore(dayjs())),
		staffId: null,
		staffTeam: null,
		staffRole: null,
		createdAt,
	};

	if (!sent.ok) {
		return {
			ok: true,
			member,
			warning: `${fullName} was added, but the invite email couldn't be sent (${sent.message}). Use Resend invite in Team & access once email is ready.`,
		};
	}

	return { ok: true, member };
}

/** Looks up the live account status & role for a single linked user_id. */
export async function getLinkedAccountSummary(userId: string): Promise<{
	status: StaffAccountStatus | null;
	/** As shown: MD, GM or another role. */
	role: TeamRole | null;
}> {
	if (!hasAdminClient()) return { status: null, role: null };
	const admin = createAdminClient();
	const [{ data: profile }, { data: roleRow }, { data: pendingInvite }] = await Promise.all([
		admin.from("profiles").select("email, is_active, job_title").eq("id", userId).maybeSingle(),
		admin.from("user_roles").select("role").eq("user_id", userId).maybeSingle(),
		admin.from("pending_invites").select("user_id").eq("user_id", userId).maybeSingle(),
	]);
	if (!profile) return { status: null, role: null };

	let locked = false;
	if (profile.email) {
		const { data: lockRow } = await admin
			.from("login_attempts")
			.select("account_locked_at")
			.eq("email", (profile.email as string).toLowerCase())
			.maybeSingle();
		locked = Boolean(lockRow?.account_locked_at);
	}

	const status: StaffAccountStatus = !profile.is_active
		? "removed"
		: locked
			? "locked"
			: pendingInvite
				? "invited"
				: "active";
	return {
		status,
		role: isAppRole(roleRow?.role)
			? teamRoleOf(roleRow.role, profile.job_title as string | null)
			: null,
	};
}

/**
 * Finds an existing profile matching `email` that is not already linked to any
 * active staff_members row, so we can link them cleanly without creating duplicates.
 */
export async function findUnlinkedProfileByEmail(email: string): Promise<string | null> {
	if (!hasAdminClient()) return null;
	const admin = createAdminClient();
	const { data: matches, error } = await admin
		.from("profiles")
		.select("id")
		.filter("email", "imatch", exactIMatch(email.trim()))
		.limit(2);
	// No match, a failed lookup, or more than one account: don't link anything.
	if (error || matches?.length !== 1) return null;
	const profile = matches[0];

	const { data: alreadyLinked } = await admin
		.from("staff_members")
		.select("id")
		.eq("is_active", true)
		.eq("user_id", profile.id)
		.maybeSingle();
	return alreadyLinked ? null : (profile.id as string);
}

/** Keeps a linked profile's name & phone aligned when edited from /staff. */
export async function syncLinkedProfileContact(input: {
	userId: string;
	title: string;
	firstName: string;
	surname: string;
	fullName: string;
	phone: string;
}) {
	if (!hasAdminClient()) return;
	const admin = createAdminClient();
	const { error } = await admin
		.from("profiles")
		.update({
			title: input.title,
			first_name: input.firstName,
			surname: input.surname,
			full_name: input.fullName,
			phone: input.phone,
		})
		.eq("id", input.userId);
	if (error) {
		console.error("Failed to sync linked profile from staff:", error.message);
		return;
	}
	const { error: authError } = await admin.auth.admin.updateUserById(input.userId, {
		user_metadata: { full_name: input.fullName, phone: input.phone },
	});
	if (authError) {
		console.error("Failed to sync auth metadata from staff:", authError.message);
	}
}

/** Keeps a linked active staff_members row's name & phone aligned when edited from /team. */
export async function syncLinkedStaffContact(input: {
	userId: string;
	title: string;
	firstName: string;
	surname: string;
	fullName: string;
	phone: string;
}): Promise<boolean> {
	const supabase = await createClient();
	const { data: staff } = await supabase
		.from("staff_members")
		.select("id, phone")
		.eq("user_id", input.userId)
		.eq("is_active", true)
		.maybeSingle();
	if (!staff) return false;

	const patch: Record<string, string> = {
		title: input.title,
		first_name: input.firstName,
		surname: input.surname,
		full_name: input.fullName,
	};
	// Only overwrite staff phone if a non-empty phone was supplied on /team
	if (input.phone.trim()) {
		patch.phone = input.phone.trim();
	}

	const { error } = await supabase.from("staff_members").update(patch).eq("id", staff.id);
	if (error) {
		// If phone collided with another active staff row, still sync the name parts.
		if (error.code === "23505" && "phone" in patch) {
			delete patch.phone;
			await supabase.from("staff_members").update(patch).eq("id", staff.id);
		} else {
			console.error("Failed to sync linked staff from team:", error.message);
			return false;
		}
	}
	return true;
}

/** Checks whether `userId` can safely be deactivated (not self, not the last active superadmin). */
export async function checkCanDeactivateUser(
	actorId: string,
	userId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
	if (userId === actorId) {
		return { ok: false, message: "You cannot deactivate your own account." };
	}
	const supabase = await createClient();
	const [{ data: owners }, { data: activeProfiles }] = await Promise.all([
		supabase.from("user_roles").select("user_id").in("role", ["superadmin"]),
		supabase.from("profiles").select("id").eq("is_active", true),
	]);
	const isTargetOwner = (owners ?? []).some((r) => r.user_id === userId);
	if (isTargetOwner) {
		const activeSet = new Set((activeProfiles ?? []).map((p) => p.id as string));
		const otherActiveOwners = (owners ?? [])
			.map((r) => r.user_id as string)
			.filter((id) => id !== userId && activeSet.has(id));
		if (otherActiveOwners.length === 0) {
			return {
				ok: false,
				message:
					"At least one active Managing Director or General Manager must remain active.",
			};
		}
	}
	return { ok: true };
}

/** Deactivates a linked app account, bans them in Auth, revokes all sessions, and writes an audit entry. */
export async function deactivateUserAccount(
	actor: SessionUser,
	userId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
	const check = await checkCanDeactivateUser(actor.id, userId);
	if (!check.ok) return check;

	const supabase = await createClient();
	const { data: updatedRows, error } = await supabase
		.from("profiles")
		.update({ is_active: false })
		.eq("id", userId)
		.select("id");
	if (error) return { ok: false, message: error.message };
	if (!updatedRows?.length) return { ok: false, message: "Linked user account not found." };

	if (hasAdminClient()) {
		const admin = createAdminClient();
		const { error: banError } = await admin.auth.admin.updateUserById(userId, {
			ban_duration: "876000h",
		});
		if (banError) {
			console.error("Failed to sync auth ban state:", banError.message);
		}
		const { error: revokeError } = await admin.rpc("revoke_user_sessions", {
			p_user_id: userId,
		});
		if (revokeError) {
			console.error("Failed to revoke sessions on deactivation:", revokeError.message);
		}
	}

	await writeUserAuditLog({
		actorId: actor.id,
		action: "user.deactivated",
		entityId: userId,
		oldValues: { is_active: true },
		newValues: { is_active: false },
	});

	return { ok: true };
}
