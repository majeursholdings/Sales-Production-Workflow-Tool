import type { SupabaseClient } from "@supabase/supabase-js";

export type SessionState = {
	/** The session still exists in Supabase Auth and isn't past its end time. */
	live: boolean;
	/** The account is active (not deactivated, not deleted). */
	active: boolean;
	/** Locked after 5 wrong passwords (all its sessions were signed out). */
	accountLocked: boolean;
	/** Unlocked by the MD or GM; the person hasn't said whether the lockout was them. */
	lockoutReview: boolean;
	/** Signed in from an invite and hasn't set a password yet. */
	needsPassword: boolean;
	/** The session still owes its second step. */
	owed: boolean;
	hasApp: boolean;
	/**
	 * Email codes apply to this person: turned on in settings, or required by
	 * company policy because they have no other method.
	 */
	hasEmail: boolean;
	/** Email codes apply only because company policy requires a second step. */
	emailRequiredByPolicy: boolean;
	/** This browser is trusted to skip the second step. */
	trustedDevice: boolean;
	/** True when the database RPC returned consolidated profile & role fields. */
	hasProfileFields: boolean;
	profile: {
		fullName: string | null;
		email: string | null;
		phone: string | null;
		avatarUrl: string | null;
	};
	role: string | null;
	/** A superadmin's job title (md or gm), for display. */
	jobTitle: string | null;
	unreadNotificationsCount: number;
};

type RawState = {
	live?: boolean;
	active?: boolean;
	accountLocked?: boolean;
	lockoutReview?: boolean;
	needsPassword?: boolean;
	hasApp?: boolean;
	twoStepEmail?: boolean;
	requireTwoStep?: boolean;
	emailPassed?: boolean;
	trustedDevice?: boolean;
	fullName?: string | null;
	email?: string | null;
	phone?: string | null;
	avatarUrl?: string | null;
	role?: string | null;
	jobTitle?: string | null;
	unreadNotificationsCount?: number | null;
};

/**
 * Everything about the signed-in session in one database call (session_state):
 * whether it's still live, whether the account is active or locked, and whether
 * it owes its second step.
 *
 * - Authenticator app set up: passed when the session is AAL2, or (if email
 *   codes are also on) when the session passed an email code.
 * - Email codes only: passed when the session passed an email code.
 * - No method, but the company requires two-step: treated as email codes.
 * - Trusted device: skips the second step for 30 days.
 *
 * Throws when the check can't be made, so callers fail closed.
 */
export async function sessionState(
	supabase: SupabaseClient,
	{
		aal,
		deviceToken,
	}: {
		aal: string | undefined;
		/** The trusted-device cookie, if this browser has one. */
		deviceToken: string | undefined;
	},
): Promise<SessionState> {
	const { data, error } = await supabase.rpc("session_state", {
		p_device_token: deviceToken ?? null,
	});
	if (error) throw new Error(`Couldn't check the session: ${error.message}`);
	const raw = (data ?? {}) as RawState;

	const hasApp = raw.hasApp === true;
	// "Require two-step verification": someone with no method set up still owes
	// a second step, and email is the one method everyone already has.
	const emailRequiredByPolicy =
		raw.requireTwoStep === true && !hasApp && raw.twoStepEmail !== true;
	const hasEmail = raw.twoStepEmail === true || emailRequiredByPolicy;
	const trustedDevice = raw.trustedDevice === true;
	const passed = (hasApp && aal === "aal2") || (hasEmail && raw.emailPassed === true);

	return {
		live: raw.live === true,
		active: raw.active === true,
		accountLocked: raw.accountLocked === true,
		lockoutReview: raw.lockoutReview === true,
		needsPassword: raw.needsPassword === true,
		owed: (hasApp || hasEmail) && !passed && !trustedDevice,
		hasApp,
		hasEmail,
		emailRequiredByPolicy,
		trustedDevice,
		hasProfileFields: "role" in raw,
		profile: {
			fullName: typeof raw.fullName === "string" ? raw.fullName : null,
			email: typeof raw.email === "string" ? raw.email : null,
			phone: typeof raw.phone === "string" ? raw.phone : null,
			avatarUrl: typeof raw.avatarUrl === "string" ? raw.avatarUrl : null,
		},
		role: typeof raw.role === "string" ? raw.role : null,
		jobTitle: typeof raw.jobTitle === "string" ? raw.jobTitle : null,
		unreadNotificationsCount:
			typeof raw.unreadNotificationsCount === "number" &&
			Number.isFinite(raw.unreadNotificationsCount)
				? raw.unreadNotificationsCount
				: 0,
	};
}
