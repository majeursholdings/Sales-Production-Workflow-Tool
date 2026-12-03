"use server";

import { exactIMatch } from "@/lib/likePattern";
import dayjs from "dayjs";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
	NIGERIAN_PHONE_MESSAGE,
	isTenDigitNigerianPhone,
	normalizeNigerianPhone,
} from "@/components/forms/form.validators";
import { sendPasswordReset, sendUnlockLink } from "@/lib/email/authEmails";
import { getPendingInvite, hasPendingInvite, sendInvite } from "@/lib/invites";
import { isAccountLocked } from "@/lib/loginLock";
import { joinName } from "@/lib/names";
import { nameSchemaParts } from "@/lib/nameSchema";
import {
	TEAM_ROLES,
	accessFor,
	isAppRole,
	isSuperadmin,
	roleLabel,
	type AppRole,
} from "@/lib/roles";
import {
	provisionInvitedAccount,
	syncLinkedStaffContact,
	writeUserAuditLog,
} from "@/lib/server/teamAccount";
import { requireOwner } from "@/lib/session";
import { NON_PRODUCTION_ROLES, PRODUCTION_ROLES, type StaffTeam } from "@/lib/staff";
import type { TeamMember } from "@/lib/team";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

export type TeamActionResult<T = undefined> =
	| (T extends undefined
			? { ok: true; warning?: string }
			: { ok: true; data: T; warning?: string })
	| { ok: false; message: string };

// What was picked: MD, GM (both superadmin) or another role
const roleSchema = z.enum(TEAM_ROLES);

const staffLinkSchema = z.object({
	team: z.enum(["Production", "Non-production"]),
	role: z.string().trim().min(1, "Payroll role is required").max(80),
	phone: z
		.string()
		.trim()
		.min(1, "Phone number is required")
		.max(24, "Phone number is too long")
		.refine(isTenDigitNigerianPhone, NIGERIAN_PHONE_MESSAGE),
	rate: z
		.number()
		.positive("Hourly rate must be above ₦0")
		.max(10_000_000, "Hourly rate looks too high"),
	hoursPerMonth: z
		.number()
		.positive("Hours per month must be above 0")
		.max(744, "Hours per month cannot exceed 744"),
	notes: z.string().trim().max(2000, "Notes must be under 2,000 characters").default(""),
});

const createMemberSchema = z.object({
	...nameSchemaParts,
	email: z.string().trim().toLowerCase().email("Enter a valid work email"),
	phone: z.string().trim().max(40, "Phone number is too long").optional().default(""),
	role: roleSchema,
	/** Optional: also add this person to Staff payroll and link both records. */
	staff: staffLinkSchema.optional(),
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

function revalidateStaffRoutes() {
	revalidatePath("/staff");
	revalidatePath("/cost-rates");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
	revalidatePath("/work-orders", "layout");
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

	const { title, firstName, surname, email, role, staff: staffInput } = parsed.data;
	const fullName = joinName({ firstName, surname });
	const supabase = await createClient();

	let staffPhone = "";
	if (staffInput) {
		const validRoles =
			staffInput.team === "Production" ? PRODUCTION_ROLES : NON_PRODUCTION_ROLES;
		if (!validRoles.includes(staffInput.role)) {
			return {
				ok: false,
				message: `Pick a ${staffInput.team.toLowerCase()} role for Staff payroll.`,
			};
		}
		const normalized = normalizeNigerianPhone(staffInput.phone);
		if (!normalized) return { ok: false, message: NIGERIAN_PHONE_MESSAGE };
		staffPhone = normalized;

		// Check active staff conflicts before creating the auth account
		const [{ data: emailMatch }, { data: phoneMatch }] = await Promise.all([
			supabase
				.from("staff_members")
				.select("id")
				.eq("is_active", true)
				.filter("email", "imatch", exactIMatch(email))
				.limit(1)
				.maybeSingle(),
			supabase
				.from("staff_members")
				.select("id")
				.eq("is_active", true)
				.eq("phone", staffPhone)
				.maybeSingle(),
		]);
		if (emailMatch) {
			return {
				ok: false,
				message: `An active staff member already uses ${email}. Uncheck "Also add to Staff payroll" to link them automatically.`,
			};
		}
		if (phoneMatch) {
			return {
				ok: false,
				message: `Another active staff member already uses ${staffPhone}.`,
			};
		}
	}

	const effectivePhone = staffPhone || parsed.data.phone;
	const provisioned = await provisionInvitedAccount({
		actor,
		title,
		firstName,
		surname,
		email,
		phone: effectivePhone,
		role,
	});
	if (!provisioned.ok) {
		return { ok: false, message: provisioned.message };
	}

	const member: TeamMember = { ...provisioned.member };
	const warnings: string[] = [];
	if (provisioned.warning) warnings.push(provisioned.warning);

	if (staffInput) {
		const staffPayload = {
			user_id: member.id,
			full_name: fullName,
			title,
			first_name: firstName,
			surname,
			role: staffInput.role,
			team: staffInput.team,
			phone: staffPhone,
			email,
			hourly_rate: Math.round(staffInput.rate * 100) / 100,
			hours_per_month: Math.round(staffInput.hoursPerMonth * 100) / 100,
			notes: staffInput.notes,
		};
		const { data: staffRow, error: staffError } = await supabase
			.from("staff_members")
			.insert(staffPayload)
			.select("id, team, role")
			.single();

		if (staffError || !staffRow) {
			warnings.push(
				`Account created, but adding to Staff payroll failed (${staffError?.message ?? "unknown error"}). You can add them on the Staff page.`,
			);
		} else {
			member.staffId = staffRow.id as string;
			member.staffTeam = staffRow.team as StaffTeam;
			member.staffRole = staffRow.role as string;
			await supabase.from("audit_logs").insert({
				actor_id: actor.id,
				action: "staff.created",
				entity_type: "staff_member",
				entity_id: staffRow.id,
				new_values: staffPayload,
			});
			revalidateStaffRoutes();
		}
	} else {
		// If an unlinked active staff row already has this email, link it automatically
		const { data: existingStaff } = await supabase
			.from("staff_members")
			.select("id, team, role")
			.eq("is_active", true)
			.is("user_id", null)
			.filter("email", "imatch", exactIMatch(email))
			.limit(1)
			.maybeSingle();
		if (existingStaff) {
			const { error: linkError } = await supabase
				.from("staff_members")
				.update({ user_id: member.id })
				.eq("id", existingStaff.id);
			if (!linkError) {
				member.staffId = existingStaff.id as string;
				member.staffTeam = existingStaff.team as StaffTeam;
				member.staffRole = existingStaff.role as string;
				revalidateStaffRoutes();
			}
		}
	}

	revalidatePath("/team");
	return {
		ok: true,
		data: member,
		warning: warnings.length ? warnings.join(" ") : undefined,
	};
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

	const { userId, title, firstName, surname, phone, role: teamRole } = parsed.data;
	const { role, jobTitle } = accessFor(teamRole);
	const fullName = joinName({ firstName, surname });
	const supabase = await createClient();

	const [{ data: existingProfile }, { data: existingRole }] = await Promise.all([
		supabase
			.from("profiles")
			.select(
				"id, title, first_name, surname, full_name, email, phone, avatar_url, is_active, job_title, created_at",
			)
			.eq("id", userId)
			.single(),
		supabase.from("user_roles").select("role").eq("user_id", userId).maybeSingle(),
	]);

	if (!existingProfile) {
		return { ok: false, message: "Team member not found." };
	}

	const previousRole = (existingRole?.role as AppRole | undefined) ?? null;

	const previousJobTitle = (existingProfile.job_title as string | null) ?? null;

	// Never leave the workspace without an active superadmin (MD or GM).
	if (previousRole && isSuperadmin(previousRole) && !isSuperadmin(role)) {
		const [{ data: owners }, { data: activeProfiles }] = await Promise.all([
			supabase.from("user_roles").select("user_id").in("role", ["superadmin"]),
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
					"At least one active Managing Director or General Manager (superadmin) must remain assigned.",
			};
		}
	}

	const { error: profileError } = await supabase
		.from("profiles")
		.update({
			full_name: fullName,
			title,
			first_name: firstName,
			surname,
			phone,
			job_title: jobTitle,
		})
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
			// (MD ↔ GM is the same access, so sessions stay.)
			const { error: revokeError } = await admin.rpc("revoke_user_sessions", {
				p_user_id: userId,
			});
			if (revokeError) {
				console.error(
					"Failed to revoke user sessions on role change:",
					revokeError.message,
				);
			}
		}
	}

	const syncedStaff = await syncLinkedStaffContact({
		userId,
		title,
		firstName,
		surname,
		fullName,
		phone,
	});

	await writeUserAuditLog({
		actorId: actor.id,
		action:
			previousRole !== role || previousJobTitle !== jobTitle
				? "user.role_changed"
				: "user.updated",
		entityId: userId,
		oldValues: {
			title: existingProfile.title,
			first_name: existingProfile.first_name,
			surname: existingProfile.surname,
			full_name: existingProfile.full_name,
			phone: existingProfile.phone,
			role: previousRole,
			job_title: previousJobTitle,
		},
		newValues: {
			title,
			first_name: firstName,
			surname,
			full_name: fullName,
			phone,
			role,
			job_title: jobTitle,
		},
	});

	revalidatePath("/team");
	if (syncedStaff) {
		revalidateStaffRoutes();
	}
	if (userId === actor.id) {
		revalidatePath("/", "layout");
	}

	const [locked, pendingInvite, { data: linkedStaff }] = await Promise.all([
		hasAdminClient() ? isAccountLocked(existingProfile.email) : Promise.resolve(false),
		hasAdminClient() ? getPendingInvite(existingProfile.id) : Promise.resolve(null),
		supabase
			.from("staff_members")
			.select("id, team, role")
			.eq("user_id", userId)
			.eq("is_active", true)
			.maybeSingle(),
	]);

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
			role: teamRole,
			isActive: existingProfile.is_active,
			locked,
			invitePending: pendingInvite !== null,
			inviteExpiresAt: pendingInvite?.expiresAt ?? null,
			inviteExpired: Boolean(
				pendingInvite && dayjs(pendingInvite.expiresAt).isBefore(dayjs()),
			),
			staffId: (linkedStaff?.id as string | undefined) ?? null,
			staffTeam: (linkedStaff?.team as StaffTeam | undefined) ?? null,
			staffRole: (linkedStaff?.role as string | undefined) ?? null,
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
						"At least one active Managing Director or General Manager (superadmin) must remain active.",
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

	await writeUserAuditLog({
		actorId: actor.id,
		action: isActive ? "user.reactivated" : "user.deactivated",
		entityId: userId,
		oldValues: { is_active: !isActive },
		newValues: { is_active: isActive },
	});

	revalidatePath("/team");
	revalidatePath("/staff");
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

	await writeUserAuditLog({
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

	await writeUserAuditLog({
		actorId: actor.id,
		action: "user.unlocked",
		entityId: parsed.data,
		newValues: { email, link_sent: sent.ok },
	});
	revalidatePath("/team");
	revalidatePath("/staff");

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
		admin
			.from("profiles")
			.select("full_name, is_active, job_title")
			.eq("id", parsed.data)
			.maybeSingle(),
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

	const assignedRole = isAppRole(roleRow?.role)
		? roleLabel(roleRow.role, profile.job_title as string | null)
		: undefined;
	const sent = await sendInvite(user.id, user.email, profile.full_name ?? "", {
		invitedBy: { name: actor.name, role: actor.role },
		assignedRole,
	});
	if (!sent.ok) return { ok: false, message: sent.message };

	await writeUserAuditLog({
		actorId: actor.id,
		action: "user.invite_resent",
		entityId: user.id,
		newValues: { email: user.email, expires_at: sent.expiresAt },
	});
	revalidatePath("/team");
	revalidatePath("/staff");
	return { ok: true, data: { inviteExpiresAt: sent.expiresAt } };
}
