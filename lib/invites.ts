import { randomBytes } from "node:crypto";
import dayjs from "dayjs";
import { appUrl } from "@/lib/appUrl";
import { getEmailBranding } from "@/lib/data/companySettings";
import { sendEmail, TOO_SOON, canSendTo, formatSender } from "@/lib/email/mailer";
import { inviteEmail } from "@/lib/email/templates";
import { tokenHash } from "@/lib/trustedDevices";
import { createAdminClient } from "@/utils/supabase/admin";

/**
 * Invites: the MD or GM sets name, email and role; the person gets a link to
 * set their own password. The link carries our own token (valid 48 hours; only
 * its hash is stored) and is emailed by the app (nodemailer).
 *
 * Server-only. Deliberately not a "use server" file: these take a user id.
 */

export const INVITE_HOURS = 48;

export type SendInviteResult =
	{ ok: true; expiresAt: string } | { ok: false; message: string; expiresAt?: string };

/**
 * Issues a fresh invite link (replacing any earlier one) and emails it.
 * When `ensurePending` is true (initial account creation), the `pending_invites`
 * row is persisted before checking the send throttle so the account is always
 * tracked as awaiting password setup even if email delivery fails.
 */
export async function sendInvite(
	userId: string,
	email: string,
	fullName: string,
	{
		ensurePending = false,
		invitedBy,
		assignedRole,
	}: {
		ensurePending?: boolean;
		invitedBy?: { name: string; role?: string };
		assignedRole?: string;
	} = {},
): Promise<SendInviteResult> {
	if (!ensurePending && !(await canSendTo(email, "invite"))) {
		return { ok: false, message: TOO_SOON };
	}

	const token = randomBytes(32).toString("base64url");
	const now = dayjs();
	const expiresAt = now.add(INVITE_HOURS, "hour").toISOString();
	const { error } = await createAdminClient()
		.from("pending_invites")
		.upsert({
			user_id: userId,
			token_hash: tokenHash(token),
			expires_at: expiresAt,
			created_at: now.toISOString(),
		});
	if (error) return { ok: false, message: error.message };

	if (ensurePending && !(await canSendTo(email, "invite"))) {
		return { ok: false, message: TOO_SOON, expiresAt };
	}

	const [baseUrl, branding] = await Promise.all([appUrl(), getEmailBranding()]);
	const link = `${baseUrl}/auth/invite?token=${token}`;
	const sent = await sendEmail(
		inviteEmail(email, fullName, link, {
			brandName: branding.brandName,
			from: formatSender(branding.senderName, branding.fromEmail),
			invitedBy,
			assignedRole,
		}),
	);
	if (!sent.ok) return { ok: false, message: sent.message, expiresAt };
	return { ok: true, expiresAt };
}

/** The account an unexpired invite token belongs to, or null. */
export async function inviteOwner(token: string): Promise<{ userId: string } | null> {
	const { data } = await createAdminClient()
		.from("pending_invites")
		.select("user_id, expires_at")
		.eq("token_hash", tokenHash(token))
		.maybeSingle();
	if (!data || !dayjs(data.expires_at).isAfter(dayjs())) return null;
	return { userId: data.user_id };
}

/**
 * Uses up an invite link: swaps its stored hash for a random one, atomically, so
 * the emailed link works once (a forwarded or leaked copy can't sign in again,
 * and two clicks at once can't both pass). The pending row stays, so the person
 * is still asked to set a password; a resend issues a new link. True if this
 * call was the one that used it.
 */
export async function consumeInvite(token: string, userId: string): Promise<boolean> {
	const { data, error } = await createAdminClient()
		.from("pending_invites")
		.update({ token_hash: tokenHash(randomBytes(32).toString("base64url")) })
		.eq("token_hash", tokenHash(token))
		.eq("user_id", userId)
		.gt("expires_at", new Date().toISOString())
		.select("user_id");
	return !error && (data?.length ?? 0) === 1;
}

/** Pending invite expiry for this person, or null if they already set a password. */
export async function getPendingInvite(userId: string): Promise<{ expiresAt: string } | null> {
	const { data } = await createAdminClient()
		.from("pending_invites")
		.select("user_id, expires_at")
		.eq("user_id", userId)
		.maybeSingle();
	if (!data) return null;
	return { expiresAt: data.expires_at as string };
}

/** Whether this person still has an invite to accept (no password set yet). */
export async function hasPendingInvite(userId: string): Promise<boolean> {
	return Boolean(await getPendingInvite(userId));
}

/** Invite used: forget the token. */
export async function finishInvite(userId: string) {
	await createAdminClient().from("pending_invites").delete().eq("user_id", userId);
}
