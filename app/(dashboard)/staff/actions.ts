"use server";

import { exactIMatch } from "@/lib/likePattern";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
	NIGERIAN_PHONE_MESSAGE,
	isTenDigitNigerianPhone,
	normalizeNigerianPhone,
} from "@/components/forms/form.validators";
import { joinName } from "@/lib/names";
import { nameSchemaParts } from "@/lib/nameSchema";
import { TEAM_ROLES, isSuperadmin, type TeamRole } from "@/lib/roles";
import {
	checkCanDeactivateUser,
	deactivateUserAccount,
	findUnlinkedProfileByEmail,
	getLinkedAccountSummary,
	provisionInvitedAccount,
	syncLinkedProfileContact,
} from "@/lib/server/teamAccount";
import { requirePermission } from "@/lib/session";
import {
	NON_PRODUCTION_ROLES,
	PRODUCTION_ROLES,
	type StaffMember,
	type StaffTeam,
} from "@/lib/staff";
import type { StaffAccountStatus } from "@/lib/staffTeamLink";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

export type ActionResult<T = undefined> =
	| (T extends undefined
			? { ok: true; warning?: string }
			: { ok: true; data: T; warning?: string })
	| { ok: false; message: string };

const STAFF_SELECT =
	"id, user_id, full_name, title, first_name, surname, role, team, phone, email, hourly_rate, hours_per_month, notes";

const staffSchema = z.object({
	id: z.string().uuid("Invalid staff ID").optional(),
	...nameSchemaParts,
	role: z.string().trim().min(1, "Role is required").max(80, "Role is too long"),
	team: z.enum(["Production", "Non-production"]),
	phone: z
		.string()
		.trim()
		.min(1, "Phone number is required")
		.max(24, "Phone number is too long")
		.refine(isTenDigitNigerianPhone, NIGERIAN_PHONE_MESSAGE),
	email: z.string().trim().toLowerCase().email("Enter a valid email").max(200),
	rate: z
		.number()
		.positive("Hourly rate must be above ₦0")
		.max(10_000_000, "Hourly rate looks too high"),
	hoursPerMonth: z
		.number()
		.positive("Hours per month must be above 0")
		.max(744, "Hours per month cannot exceed 744"),
	notes: z.string().trim().max(2000, "Notes must be under 2,000 characters").default(""),
	/** Optional: also create a Quote Automation Tool login and send an invite (MD/GM only). */
	inviteToApp: z.boolean().optional().default(false),
	// What was picked: MD, GM (both superadmin) or another role
	appRole: z.enum(TEAM_ROLES).optional(),
});

function allowedRolesFor(team: StaffTeam): readonly string[] {
	return team === "Production" ? PRODUCTION_ROLES : NON_PRODUCTION_ROLES;
}

function toStaffMember(
	row: {
		id: string;
		user_id?: string | null;
		full_name: string;
		title: string | null;
		first_name: string | null;
		surname: string | null;
		role: string;
		team: string;
		phone: string | null;
		email: string | null;
		hourly_rate: number | string;
		hours_per_month: number | string;
		notes: string | null;
	},
	account?: { status: StaffAccountStatus | null; role: TeamRole | null },
): StaffMember {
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
		userId: row.user_id ?? null,
		accountStatus: account?.status ?? null,
		accountRole: account?.role ?? null,
	};
}

function revalidateStaffConsumers(includeTeam = false) {
	revalidatePath("/staff");
	revalidatePath("/cost-rates");
	revalidatePath("/furniture-types", "layout");
	revalidatePath("/quotes/new", "layout");
	revalidatePath("/work-orders", "layout");
	if (includeTeam) {
		revalidatePath("/team");
	}
}

async function writeStaffAudit(
	supabase: Awaited<ReturnType<typeof createClient>>,
	params: {
		actorId: string;
		action: string;
		entityId: string;
		oldValues?: Record<string, unknown> | null;
		newValues?: Record<string, unknown> | null;
	},
) {
	const { error } = await supabase.from("audit_logs").insert({
		actor_id: params.actorId,
		action: params.action,
		entity_type: "staff_member",
		entity_id: params.entityId,
		old_values: params.oldValues ?? null,
		new_values: params.newValues ?? null,
	});
	if (error) {
		console.error(`Failed to write staff audit log (${params.action}):`, error.message);
	}
}

function uniqueStaffErrorMessage(
	error: { code?: string; message?: string } | null | undefined,
): string | null {
	if (error?.code !== "23505") return null;
	if (error.message?.includes("staff_members_active_phone_uidx")) {
		return "Another active staff member already uses this phone number.";
	}
	if (error.message?.includes("staff_members_active_email_uidx")) {
		return "Another active staff member already uses this email address.";
	}
	if (error.message?.includes("staff_members_active_user_id_uidx")) {
		return "That user account is already linked to another active staff member.";
	}
	return "Another active staff member already uses this phone number or email address.";
}

async function findActiveStaffConflict(
	supabase: Awaited<ReturnType<typeof createClient>>,
	email: string,
	phone: string,
	excludeId?: string,
): Promise<string | null> {
	let emailQuery = supabase
		.from("staff_members")
		.select("id")
		.eq("is_active", true)
		.filter("email", "imatch", exactIMatch(email));
	let phoneQuery = supabase
		.from("staff_members")
		.select("id")
		.eq("is_active", true)
		.eq("phone", phone);

	if (excludeId) {
		emailQuery = emailQuery.neq("id", excludeId);
		phoneQuery = phoneQuery.neq("id", excludeId);
	}

	const [{ data: emailMatch }, { data: phoneMatch }] = await Promise.all([
		emailQuery.limit(1).maybeSingle(),
		phoneQuery.limit(1).maybeSingle(),
	]);

	if (emailMatch) {
		return `Another active staff member already uses ${email}.`;
	}
	if (phoneMatch) {
		return `Another active staff member already uses ${phone}.`;
	}
	return null;
}

export async function saveStaffMemberAction(
	rawInput: z.input<typeof staffSchema>,
): Promise<ActionResult<StaffMember>> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = staffSchema.safeParse(rawInput);
	if (!parsed.success) {
		return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid staff details." };
	}

	const input = parsed.data;
	const normalizedPhone = normalizeNigerianPhone(input.phone);
	if (!normalizedPhone) {
		return { ok: false, message: NIGERIAN_PHONE_MESSAGE };
	}

	const wantsInvite = Boolean(input.inviteToApp);
	if (wantsInvite) {
		if (!isSuperadmin(actor.roleKey)) {
			return {
				ok: false,
				message:
					"Only the Managing Director or General Manager can invite people to the app.",
			};
		}
		if (!hasAdminClient()) {
			return {
				ok: false,
				message:
					"Add SUPABASE_SECRET_KEY to your server environment (.env.local) before sending app invites.",
			};
		}
		if (!input.appRole) {
			return { ok: false, message: "Select an app role for the invite." };
		}
	}

	const fullName = joinName(input);
	const roundedRate = Math.round(input.rate * 100) / 100;
	const roundedHours = Math.round(input.hoursPerMonth * 100) / 100;
	const supabase = await createClient();

	const payload = {
		full_name: fullName,
		title: input.title,
		first_name: input.firstName,
		surname: input.surname,
		role: input.role,
		team: input.team,
		phone: normalizedPhone,
		email: input.email,
		hourly_rate: roundedRate,
		hours_per_month: roundedHours,
		notes: input.notes,
	};

	// ── Edit existing staff member ──────────────────────────────────────────
	if (input.id) {
		const { data: before, error: readError } = await supabase
			.from("staff_members")
			.select(STAFF_SELECT)
			.eq("id", input.id)
			.eq("is_active", true)
			.maybeSingle();

		if (readError) {
			return { ok: false, message: readError.message };
		}
		if (!before) {
			return { ok: false, message: "Staff member not found or already removed." };
		}
		if (before.team !== input.team) {
			return {
				ok: false,
				message: "A person's team can't be changed. Remove and re-add them to move teams.",
			};
		}
		const validRoles = allowedRolesFor(input.team);
		if (!validRoles.includes(input.role) && input.role !== before.role) {
			return {
				ok: false,
				message: `Pick a ${input.team.toLowerCase()} role for this team member.`,
			};
		}

		// Linked staff keep their auth email anchored to Team & access
		const effectiveEmail = before.user_id ? before.email : input.email;
		const conflict = await findActiveStaffConflict(
			supabase,
			effectiveEmail,
			normalizedPhone,
			input.id,
		);
		if (conflict) {
			return { ok: false, message: conflict };
		}

		let nextUserId = (before.user_id as string | null) ?? null;
		let inviteWarning: string | undefined;
		let provisionedAccount: { status: StaffAccountStatus; role: TeamRole } | undefined;

		if (!nextUserId && wantsInvite && input.appRole) {
			// Check whether an account with this email already exists before updating staff
			const admin = createAdminClient();
			const { data: existingProfile } = await admin
				.from("profiles")
				.select("id")
				.filter("email", "imatch", exactIMatch(effectiveEmail))
				.limit(1)
				.maybeSingle();
			if (existingProfile) {
				return {
					ok: false,
					message: `An account with ${effectiveEmail} already exists in Team & access.`,
				};
			}

			const provisioned = await provisionInvitedAccount({
				actor,
				title: input.title,
				firstName: input.firstName,
				surname: input.surname,
				email: effectiveEmail,
				phone: normalizedPhone,
				role: input.appRole,
			});
			if (!provisioned.ok) {
				return { ok: false, message: provisioned.message };
			}
			nextUserId = provisioned.member.id;
			inviteWarning = provisioned.warning;
			provisionedAccount = {
				status: provisioned.member.invitePending ? "invited" : "active",
				role: input.appRole,
			};
		}

		const updatePayload = {
			...payload,
			email: effectiveEmail,
			user_id: nextUserId,
		};

		const { data, error } = await supabase
			.from("staff_members")
			.update(updatePayload)
			.eq("id", input.id)
			.eq("is_active", true)
			.select(STAFF_SELECT)
			.single();

		if (error || !data) {
			return {
				ok: false,
				message:
					uniqueStaffErrorMessage(error) ??
					error?.message ??
					"Could not update staff member.",
			};
		}

		// Keep linked profile name & phone aligned when an owner (or the person themselves) edits it
		if (before.user_id && (isSuperadmin(actor.roleKey) || before.user_id === actor.id)) {
			await syncLinkedProfileContact({
				userId: before.user_id as string,
				title: input.title,
				firstName: input.firstName,
				surname: input.surname,
				fullName,
				phone: normalizedPhone,
			});
			if (before.user_id === actor.id) {
				revalidatePath("/", "layout");
			}
		}

		await writeStaffAudit(supabase, {
			actorId: actor.id,
			action: "staff.updated",
			entityId: data.id,
			oldValues: {
				full_name: before.full_name,
				title: before.title,
				first_name: before.first_name,
				surname: before.surname,
				role: before.role,
				team: before.team,
				phone: before.phone,
				email: before.email,
				hourly_rate: Number(before.hourly_rate),
				hours_per_month: Number(before.hours_per_month),
				notes: before.notes,
				user_id: before.user_id,
			},
			newValues: updatePayload,
		});

		const linkedAccount = provisionedAccount
			? provisionedAccount
			: nextUserId
				? await getLinkedAccountSummary(nextUserId)
				: undefined;

		revalidateStaffConsumers(Boolean(nextUserId));
		return {
			ok: true,
			data: toStaffMember(data, linkedAccount),
			warning: inviteWarning,
		};
	}

	// ── Add new staff member ────────────────────────────────────────────────
	if (!allowedRolesFor(input.team).includes(input.role)) {
		return {
			ok: false,
			message: `Pick a ${input.team.toLowerCase()} role for this team member.`,
		};
	}

	const conflict = await findActiveStaffConflict(supabase, input.email, normalizedPhone);
	if (conflict) {
		return { ok: false, message: conflict };
	}

	if (wantsInvite) {
		const admin = createAdminClient();
		const { data: existingProfile } = await admin
			.from("profiles")
			.select("id")
			.filter("email", "imatch", exactIMatch(input.email))
			.limit(1)
			.maybeSingle();
		if (existingProfile) {
			return {
				ok: false,
				message: `An account with ${input.email} already exists in Team & access. Uncheck the invite box to add them to payroll and link automatically.`,
			};
		}
	}

	// Auto-link if an unlinked app account already exists for this email (when not inviting)
	const existingUnlinkedUserId = !wantsInvite
		? await findUnlinkedProfileByEmail(input.email)
		: null;

	const { data: inserted, error: insertError } = await supabase
		.from("staff_members")
		.insert({
			...payload,
			user_id: existingUnlinkedUserId,
		})
		.select(STAFF_SELECT)
		.single();

	if (insertError || !inserted) {
		return {
			ok: false,
			message:
				uniqueStaffErrorMessage(insertError) ??
				insertError?.message ??
				"Could not add staff member.",
		};
	}

	let finalRow = inserted;
	let inviteWarning: string | undefined;
	let linkedAccount: { status: StaffAccountStatus | null; role: TeamRole | null } | undefined;

	if (wantsInvite && input.appRole) {
		const provisioned = await provisionInvitedAccount({
			actor,
			title: input.title,
			firstName: input.firstName,
			surname: input.surname,
			email: input.email,
			phone: normalizedPhone,
			role: input.appRole,
		});
		if (!provisioned.ok) {
			// Roll back the staff row so failed invites don't leave a half-created record
			await supabase.from("staff_members").delete().eq("id", inserted.id);
			return { ok: false, message: provisioned.message };
		}

		const { data: linkedRow, error: linkError } = await supabase
			.from("staff_members")
			.update({ user_id: provisioned.member.id })
			.eq("id", inserted.id)
			.select(STAFF_SELECT)
			.single();

		if (!linkError && linkedRow) {
			finalRow = linkedRow;
		}
		inviteWarning = provisioned.warning;
		linkedAccount = {
			status: provisioned.member.invitePending ? "invited" : "active",
			role: input.appRole,
		};
	} else if (existingUnlinkedUserId) {
		linkedAccount = await getLinkedAccountSummary(existingUnlinkedUserId);
	}

	await writeStaffAudit(supabase, {
		actorId: actor.id,
		action: "staff.created",
		entityId: finalRow.id,
		newValues: { ...payload, user_id: finalRow.user_id },
	});

	revalidateStaffConsumers(Boolean(finalRow.user_id));
	return {
		ok: true,
		data: toStaffMember(finalRow, linkedAccount),
		warning: inviteWarning,
	};
}

export async function removeStaffMemberAction(
	id: string,
	options?: { removeAppAccess?: boolean },
): Promise<ActionResult> {
	const actor = await requirePermission("pricing_rules.edit");
	const parsed = z.string().uuid().safeParse(id);
	if (!parsed.success) {
		return { ok: false, message: "Invalid staff ID." };
	}

	const supabase = await createClient();
	const { data: before, error: readError } = await supabase
		.from("staff_members")
		.select("id, user_id, full_name, role, team, email, phone, hourly_rate, hours_per_month")
		.eq("id", parsed.data)
		.eq("is_active", true)
		.maybeSingle();

	if (readError) {
		return { ok: false, message: readError.message };
	}
	if (!before) {
		return { ok: false, message: "Staff member not found or already removed." };
	}

	const shouldDeactivateApp = Boolean(options?.removeAppAccess && before.user_id);
	if (shouldDeactivateApp) {
		if (!isSuperadmin(actor.roleKey)) {
			return {
				ok: false,
				message: "Only the Managing Director or General Manager can remove app access.",
			};
		}
		const check = await checkCanDeactivateUser(actor.id, before.user_id as string);
		if (!check.ok) {
			return { ok: false, message: check.message };
		}
	}

	const { data: updated, error } = await supabase
		.from("staff_members")
		.update({ is_active: false })
		.eq("id", parsed.data)
		.eq("is_active", true)
		.select("id");

	if (error) {
		return { ok: false, message: error.message };
	}
	if (!updated?.length) {
		return { ok: false, message: "Staff member not found or already removed." };
	}

	let warning: string | undefined;
	if (shouldDeactivateApp) {
		const deactivated = await deactivateUserAccount(actor, before.user_id as string);
		if (!deactivated.ok) {
			warning = `${before.full_name} was removed from staff, but their app access couldn't be removed (${deactivated.message}).`;
		}
	}

	await writeStaffAudit(supabase, {
		actorId: actor.id,
		action: "staff.removed",
		entityId: parsed.data,
		oldValues: {
			full_name: before.full_name,
			role: before.role,
			team: before.team,
			email: before.email,
			phone: before.phone,
			hourly_rate: Number(before.hourly_rate),
			hours_per_month: Number(before.hours_per_month),
			user_id: before.user_id,
			is_active: true,
		},
		newValues: { is_active: false, app_access_removed: shouldDeactivateApp && !warning },
	});

	revalidateStaffConsumers(Boolean(before.user_id));
	return warning ? { ok: true, warning } : { ok: true };
}
