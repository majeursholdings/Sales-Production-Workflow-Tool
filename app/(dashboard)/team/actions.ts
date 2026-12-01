"use server";

import dayjs from "dayjs";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { sendPasswordReset, sendUnlockLink } from "@/lib/email/authEmails";
import { getPendingInvite, hasPendingInvite, sendInvite } from "@/lib/invites";
import { isAccountLocked } from "@/lib/loginLock";
import { APP_ROLES, ROLE_LABELS, isAppRole, isOwnerAppRole, type AppRole } from "@/lib/roles";
import { requireOwner } from "@/lib/session";
import { joinName } from "@/lib/names";
import { nameSchemaParts } from "@/lib/nameSchema";
import type { TeamMember } from "@/lib/team";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

export type TeamActionResult<T = undefined> =
	| (T extends undefined
			? { ok: true; warning?: string }
			: { ok: true; data: T; warning?: string })
	| { ok: false; message: string };

const roleSchema = z.enum(APP_ROLES);

const createMemberSchema = z.object({
	...nameSchemaParts,
	email: z.string().trim().toLowerCase().email("Enter a valid work email"),
	phone: z.string().trim().max(40, "Phone number is too long").optional().default(""),
	role: roleSchema,
});

const updateMemberSchema = z.object({
	userId: z.string().uuid("Invalid user ID"),
	...nameSchemaParts,
	phone: z.string().trim().max(40, "Phone number is too long").optional().default(""),
	role: roleSchema,
});

const toggleActiveSchema = z.object({
	userId: z.string().uuid("Invalid user ID"),
	isActive: z.boolean(),
});

async function writeAuditLog(params: {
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

export async function createTeamMemberAction(
	rawInput: z.input<typeof createMemberSchema>,
): Promise<TeamActionResult<TeamMember>> {
	const actor = await requireOwner();

	if (!hasAdminClient()) {
		return {
			ok: false,
			message:
				"Add SUPABASE_SECRET_KEY to your server environment (.env.local) before creating accounts from Team & access.",
		};
	}

	const parsed = createMemberSchema.safeParse(rawInput);
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? "Please check the form fields.",
		};
	}

	const { title, firstName, surname, email, phone, role } = parsed.data;
	const fullName = joinName({ firstName, surname });
	const admin = createAdminClient();

	// No password: they set their own from the invite link (lib/invites.ts)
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
		assignedRole: ROLE_LABELS[role],
	});

	await writeAuditLog({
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
			invite_sent: sent.ok,
		},
	});

	revalidatePath("/team");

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
		role,
		isActive: true,
		locked: false,
		invitePending: inviteExpiresAt !== null,
		inviteExpiresAt,
		inviteExpired: Boolean(inviteExpiresAt && dayjs(inviteExpiresAt).isBefore(dayjs())),
		createdAt,
	};

	if (!sent.ok) {
		return {
			ok: true,
			data: member,
			warning: `${fullName} was added, but the invite email couldn't be sent (${sent.message}). Use Resend invite from the table once email is ready.`,
		};
	}

	return { ok: true, data: member };
}

export async function updateTeamMemberAction(
	rawInput: z.input<typeof updateMemberSchema>,
): Promise<TeamActionResult<TeamMember>> {
	const actor = await requireOwner();

	const parsed = updateMemberSchema.safeParse(rawInput);
	if (!parsed.success) {
		return {
			ok: false,
			message: parsed.error.issues[0]?.message ?? "Please check the form fields.",
		};
	}

	const { userId, title, firstName, surname, phone, role } = parsed.data;
	const fullName = joinName({ firstName, surname });
	const supabase = await createClient();

	const [{ data: existingProfile }, { data: existingRole }] = await Promise.all([
		supabase
			.from("profiles")
			.select(
				"id, title, first_name, surname, full_name, email, phone, avatar_url, is_active, created_at",
			)
			.eq("id", userId)
			.single(),
		supabase.from("user_roles").select("role").eq("user_id", userId).maybeSingle(),
	]);

	if (!existingProfile) {
		return { ok: false, message: "Team member not found." };
	}

	const previousRole = (existingRole?.role as AppRole | undefined) ?? null;

	// Never leave the workspace without an active MD or GM.
	if (previousRole && isOwnerAppRole(previousRole) && !isOwnerAppRole(role)) {
		const [{ data: owners }, { data: activeProfiles }] = await Promise.all([
			supabase.from("user_roles").select("user_id").in("role", ["md", "gm"]),
			supabase.from("profiles").select("id").eq("is_active", true),
		]);
		const activeSet = new Set((activeProfiles ?? []).map((p) => p.id as string));

		const otherActiveOwnerIds = (owners ?? [])
			.map((r) => r.user_id as string)
			.filter((id) => id !== userId && activeSet.has(id));

		if (otherActiveOwnerIds.length === 0) {
			return {
				ok: false,
				message:
					"At least one active Managing Director or General Manager must remain assigned.",
			};
		}
	}

	const { error: profileError } = await supabase
		.from("profiles")
		.update({ full_name: fullName, title, first_name: firstName, surname, phone })
		.eq("id", userId);

	if (profileError) {
		return { ok: false, message: profileError.message };
	}

	const { error: roleError } = await supabase.from("user_roles").upsert(
		{
			user_id: userId,
			role,
			assigned_by: actor.id,
		},
		{ onConflict: "user_id" },
	);

	if (roleError) {
		return { ok: false, message: roleError.message };
	}

	if (hasAdminClient()) {
		const admin = createAdminClient();
		const { error: authUpdateError } = await admin.auth.admin.updateUserById(userId, {
			user_metadata: { full_name: fullName, phone },
			app_metadata: { role },
		});
		if (authUpdateError) {
			console.error("Failed to sync auth metadata on update:", authUpdateError.message);
		}
		// When changing another user's role, revoke existing sessions so stale JWTs
		// are cleared immediately (RLS and session_state also enforce the live DB role).
		if (previousRole !== role && userId !== actor.id) {
			const { error: revokeError } = await admin.rpc("revoke_user_sessions", {
				p_user_id: userId,
			});
			if (revokeError) {
				console.error("Failed to revoke user sessions on role change:", revokeError.message);
			}
		}
	}

	await writeAuditLog({
		actorId: actor.id,
		action: previousRole !== role ? "user.role_changed" : "user.updated",
		entityId: userId,
		oldValues: {
			title: existingProfile.title,
			first_name: existingProfile.first_name,
			surname: existingProfile.surname,
			full_name: existingProfile.full_name,
			phone: existingProfile.phone,
			role: previousRole,
		},
		newValues: {
			title,
			first_name: firstName,
			surname,
			full_name: fullName,
			phone,
			role,
		},
	});

	revalidatePath("/team");
	if (userId === actor.id) {
		revalidatePath("/", "layout");
	}

	const [locked, pendingInvite] = hasAdminClient()
		? await Promise.all([
				isAccountLocked(existingProfile.email),
				getPendingInvite(existingProfile.id),
			])
		: [false, null];

	return {
		ok: true,
		data: {
			id: existingProfile.id,
			fullName,
			title,
			firstName,
			surname,
			email: existingProfile.email,
			phone,
			avatarUrl: existingProfile.avatar_url ?? "",
			role,
			isActive: existingProfile.is_active,
			locked,
			invitePending: pendingInvite !== null,
			inviteExpiresAt: pendingInvite?.expiresAt ?? null,
			inviteExpired: Boolean(
				pendingInvite && dayjs(pendingInvite.expiresAt).isBefore(dayjs()),
			),
			createdAt: existingProfile.created_at,
		},
	};
}

export async function setTeamMemberActiveAction(
	rawInput: z.input<typeof toggleActiveSchema>,
): Promise<TeamActionResult> {
	const actor = await requireOwner();

	const parsed = toggleActiveSchema.safeParse(rawInput);
	if (!parsed.success) {
		return { ok: false, message: "Invalid request." };
	}

	const { userId, isActive } = parsed.data;
	if (!isActive && userId === actor.id) {
		return { ok: false, message: "You cannot deactivate your own account." };
	}

	const supabase = await createClient();
	if (!isActive) {
		const [{ data: owners }, { data: activeProfiles }] = await Promise.all([
			supabase.from("user_roles").select("user_id").in("role", ["md", "gm"]),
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
	}

	const { data: updatedRows, error } = await supabase
		.from("profiles")
		.update({ is_active: isActive })
		.eq("id", userId)
		.select("id");

	if (error) {
		return { ok: false, message: error.message };
	}
	if (!updatedRows?.length) {
		return { ok: false, message: "Team member not found." };
	}

	if (hasAdminClient()) {
		const admin = createAdminClient();
		const { error: banError } = await admin.auth.admin.updateUserById(userId, {
			ban_duration: isActive ? "none" : "876000h",
		});
		if (banError) {
			console.error("Failed to sync auth ban state:", banError.message);
		}
		// Sign them out everywhere now (the proxy also refuses inactive accounts on every request)
		if (!isActive) {
			const { error: revokeError } = await admin.rpc("revoke_user_sessions", {
				p_user_id: userId,
			});
			if (revokeError) {
				console.error("Failed to revoke sessions on deactivation:", revokeError.message);
			}
		}
	}

	await writeAuditLog({
		actorId: actor.id,
		action: isActive ? "user.reactivated" : "user.deactivated",
		entityId: userId,
		oldValues: { is_active: !isActive },
		newValues: { is_active: isActive },
	});

	revalidatePath("/team");
	return { ok: true };
}

export async function sendTeamPasswordResetAction(userId: string): Promise<TeamActionResult> {
	const actor = await requireOwner();
	const parsed = z.string().uuid().safeParse(userId);
	if (!parsed.success) {
		return { ok: false, message: "Invalid request." };
	}
	if (!hasAdminClient()) {
		return { ok: false, message: "Add SUPABASE_SECRET_KEY to send password resets." };
	}

	const admin = createAdminClient();
	const { data: profile, error: profileError } = await admin
		.from("profiles")
		.select("id, email, is_active")
		.eq("id", parsed.data)
		.maybeSingle();

	if (profileError) {
		return { ok: false, message: profileError.message };
	}
	if (!profile?.email) {
		return { ok: false, message: "Team member not found." };
	}
	if (!profile.is_active) {
		return { ok: false, message: "Restore their access before sending a password reset." };
	}

	const email = profile.email.toLowerCase();
	const [locked, pending] = await Promise.all([
		isAccountLocked(email),
		hasPendingInvite(profile.id),
	]);
	if (locked) {
		return {
			ok: false,
			message: "This account is locked. Unlock it to send them a sign-in link instead.",
		};
	}
	if (pending) {
		return {
			ok: false,
			message: "They haven't set up their account yet. Resend their invite instead.",
		};
	}

	const sent = await sendPasswordReset(email, {
		reportErrors: true,
		requestedBy: { name: actor.name, role: actor.role },
	});
	if (!sent.ok) return sent;

	await writeAuditLog({
		actorId: actor.id,
		action: "user.password_reset_sent",
		entityId: profile.id,
		newValues: { email },
	});

	return { ok: true };
}

/**
 * Unlocks an account locked after 5 wrong passwords and emails the person a
 * one-time sign-in link. It lands on Security settings, which asks whether the
 * lockout was them; if not, they must set a new, stronger password. The link
 * counts as their email code; an authenticator app is still asked for.
 */
export async function unlockTeamMemberAction(
	userId: string,
): Promise<TeamActionResult<{ emailSent: boolean }>> {
	const actor = await requireOwner();
	const parsed = z.string().uuid().safeParse(userId);
	if (!parsed.success) return { ok: false, message: "Invalid request." };
	if (!hasAdminClient()) {
		return { ok: false, message: "Add SUPABASE_SECRET_KEY to unlock accounts." };
	}

	const admin = createAdminClient();
	const { data: profile, error: profileError } = await admin
		.from("profiles")
		.select("email, is_active")
		.eq("id", parsed.data)
		.maybeSingle();
	if (profileError) return { ok: false, message: profileError.message };
	if (!profile?.email) return { ok: false, message: "That person no longer exists." };
	if (!profile.is_active) {
		return { ok: false, message: "Restore their access first, then unlock the account." };
	}
	const email = profile.email.toLowerCase();

	const [{ error: clearError }, { error: reviewError }] = await Promise.all([
		admin.from("login_attempts").delete().eq("email", email),
		// Once in, they're asked whether the lockout was them (Security settings)
		admin.from("lockout_reviews").upsert({ user_id: parsed.data }),
	]);
	if (clearError) {
		return { ok: false, message: `Couldn't clear the account lock: ${clearError.message}` };
	}
	if (reviewError) {
		console.error("Failed to record lockout review:", reviewError.message);
	}

	const sent = await sendUnlockLink(email, {
		unlockedBy: { name: actor.name, role: actor.role },
	});

	await writeAuditLog({
		actorId: actor.id,
		action: "user.unlocked",
		entityId: parsed.data,
		newValues: { email, link_sent: sent.ok },
	});
	revalidatePath("/team");

	if (!sent.ok) {
		return {
			ok: true,
			data: { emailSent: false },
			warning: `Account unlocked, but the sign-in link couldn't be sent (${sent.message}). They can sign in with their password, or send them a password reset.`,
		};
	}
	return { ok: true, data: { emailSent: true } };
}

/** Sends a fresh invite link (48 hours) to someone who hasn't set a password yet. */
export async function resendInviteAction(
	userId: string,
): Promise<TeamActionResult<{ inviteExpiresAt: string }>> {
	const actor = await requireOwner();
	const parsed = z.string().uuid().safeParse(userId);
	if (!parsed.success) return { ok: false, message: "Invalid request." };
	if (!hasAdminClient())
		return { ok: false, message: "Add SUPABASE_SECRET_KEY to send invites." };

	const admin = createAdminClient();
	const [{ data }, { data: profile }, { data: roleRow }] = await Promise.all([
		admin.auth.admin.getUserById(parsed.data),
		admin.from("profiles").select("full_name, is_active").eq("id", parsed.data).maybeSingle(),
		admin.from("user_roles").select("role").eq("user_id", parsed.data).maybeSingle(),
	]);
	const user = data.user;
	if (!user?.email || !profile) return { ok: false, message: "That person no longer exists." };
	if (!profile.is_active) {
		return { ok: false, message: "Restore their access first, then resend the invite." };
	}
	if (!(await hasPendingInvite(user.id))) {
		return { ok: false, message: "They've already set up their account." };
	}

	const assignedRole = isAppRole(roleRow?.role) ? ROLE_LABELS[roleRow.role] : undefined;
	const sent = await sendInvite(user.id, user.email, profile.full_name ?? "", {
		invitedBy: { name: actor.name, role: actor.role },
		assignedRole,
	});
	if (!sent.ok) return { ok: false, message: sent.message };

	await writeAuditLog({
		actorId: actor.id,
		action: "user.invite_resent",
		entityId: user.id,
		newValues: { email: user.email, expires_at: sent.expiresAt },
	});
	revalidatePath("/team");
	return { ok: true, data: { inviteExpiresAt: sent.expiresAt } };
}
