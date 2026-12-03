import dayjs from "dayjs";
import { appUrl } from "@/lib/appUrl";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { formatSender, sendEmail } from "@/lib/email/mailer";
import { notificationEmail } from "@/lib/email/templates";
import { resolveNotificationPrefs } from "@/lib/notificationPrefs";
import type { AppRole } from "@/lib/roles";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";

export type AppNotification = {
	id: string;
	eventId: string;
	title: string;
	body: string;
	href: string;
	entityType: string;
	entityId: string;
	readAt: string | null;
	createdAt: string;
};

export type NotifyPayload = {
	userId: string;
	eventId: string;
	title: string;
	body: string;
	href?: string;
	entityType?: string;
	entityId?: string;
	/** Prevents duplicate alerts for the same user (e.g. quote expiring or birthday reminder). */
	dedupeKey?: string;
};

/**
 * Delivers an in-app and/or email notification to one user, strictly honoring
 * their Settings → Notifications preferences (`profiles.notification_prefs`).
 * Best-effort: never throws so business actions don't fail on delivery glitches.
 */
export async function notifyUser(payload: NotifyPayload): Promise<void> {
	if (!payload.userId || !hasAdminClient()) return;

	try {
		const admin = createAdminClient();
		const { data: profile } = await admin
			.from("profiles")
			.select("email, is_active, notification_prefs")
			.eq("id", payload.userId)
			.maybeSingle();

		if (!profile || !profile.is_active) return;

		const prefs = resolveNotificationPrefs(profile.notification_prefs);
		const choice = prefs.events[payload.eventId] ?? { app: true, email: false };

		let insertedNew = true;
		if (choice.app) {
			const row = {
				user_id: payload.userId,
				event_id: payload.eventId,
				title: payload.title,
				body: payload.body,
				href: payload.href ?? "",
				entity_type: payload.entityType ?? "",
				entity_id: payload.entityId ?? "",
				dedupe_key: payload.dedupeKey ?? null,
			};

			if (payload.dedupeKey) {
				const { data: existing } = await admin
					.from("notifications")
					.select("id")
					.eq("user_id", payload.userId)
					.eq("dedupe_key", payload.dedupeKey)
					.maybeSingle();
				if (existing) {
					insertedNew = false;
				} else {
					const { error } = await admin.from("notifications").insert(row);
					if (error) insertedNew = false;
				}
			} else {
				const { error } = await admin.from("notifications").insert(row);
				if (error) insertedNew = false;
			}
		}

		// Immediate email only when enabled for this event, not batched into daily summary,
		// and not a duplicate of an alert already sent (even when in-app alerts are off).
		const toEmail = typeof profile.email === "string" ? profile.email.trim() : "";
		let canSendEmail = choice.email && !prefs.dailySummary && Boolean(toEmail) && insertedNew;
		if (canSendEmail && !choice.app && payload.dedupeKey) {
			const { data: claimed, error: claimError } = await admin.rpc("claim_email_send", {
				p_email: toEmail.toLowerCase(),
				p_purpose: `notif:${payload.dedupeKey}`,
				p_seconds: 60 * 60 * 24 * 30,
			});
			if (!claimError && claimed !== true) {
				canSendEmail = false;
			}
		}
		if (canSendEmail) {
			const [company, baseUrl] = await Promise.all([
				getCompanyConfig().catch(() => null),
				appUrl().catch(() => ""),
			]);
			const link = payload.href && baseUrl ? `${baseUrl}${payload.href}` : undefined;
			await sendEmail(
				notificationEmail({
					to: toEmail,
					from: company
						? formatSender(company.sending.senderName, company.sending.fromEmail)
						: undefined,
					brandName: company?.details.tradingName || "Majeurs",
					title: payload.title,
					body: payload.body,
					link,
				}),
			);
		}
	} catch (err) {
		console.error("Notification delivery failed", err);
	}
}

/**
 * Delivers an in-app and/or email notification to every active user holding any
 * of `roles` (looked up from `public.user_roles`), excluding `excludeUserId`.
 */
export async function notifyRoles(
	roles: AppRole[],
	payload: Omit<NotifyPayload, "userId">,
	excludeUserId?: string,
): Promise<void> {
	if (!hasAdminClient() || roles.length === 0) return;
	try {
		const admin = createAdminClient();
		const { data: roleRows } = await admin
			.from("user_roles")
			.select("user_id")
			.in("role", roles);
		const ids = [...new Set((roleRows ?? []).map((r) => r.user_id as string))].filter(
			(uid) => uid !== excludeUserId,
		);
		await Promise.all(ids.map((userId) => notifyUser({ ...payload, userId })));
	} catch (err) {
		console.error("Role notification delivery failed", err);
	}
}

/**
 * Checks time-based alerts for `userId` (quotes expiring within 24 hours and
 * client birthdays within 3 days) and creates deduplicated notifications
 * honoring `profiles.notification_prefs`.
 */
export async function syncTimeBasedNotifications(userId: string): Promise<void> {
	if (!userId || !hasAdminClient()) return;

	try {
		const admin = createAdminClient();
		const today = dayjs().startOf("day");
		const tomorrowStr = today.add(1, "day").format("YYYY-MM-DD");
		const todayStr = today.format("YYYY-MM-DD");

		const [{ data: quotes }, { data: clients }] = await Promise.all([
			admin
				.from("quotes")
				.select("quote_number, client_name, valid_until")
				.eq("created_by", userId)
				.in("status", ["sent", "expiring"])
				.gte("valid_until", todayStr)
				.lte("valid_until", tomorrowStr),
			admin
				.from("clients")
				.select("id, name, birthday")
				.eq("created_by", userId)
				.neq("birthday", ""),
		]);

		for (const q of quotes ?? []) {
			const validLabel = dayjs(q.valid_until).format("D MMM YYYY");
			await notifyUser({
				userId,
				eventId: "quote_expiring",
				title: `Quote ${q.quote_number} expires soon`,
				body: `${q.client_name}'s quote is valid until ${validLabel} and has no deposit recorded yet.`,
				href: `/quotes/${q.quote_number}`,
				entityType: "quote",
				entityId: q.quote_number,
				dedupeKey: `quote_expiring:${q.quote_number}:${q.valid_until}`,
			});
		}

		const currentYear = today.year();
		for (const c of clients ?? []) {
			const parsed = dayjs(c.birthday);
			if (!parsed.isValid()) continue;
			let nextBirthday = parsed.year(currentYear).startOf("day");
			if (nextBirthday.isBefore(today)) {
				nextBirthday = nextBirthday.add(1, "year");
			}
			const diffDays = nextBirthday.diff(today, "day");
			if (diffDays >= 0 && diffDays <= 3) {
				const when =
					diffDays === 0
						? "today"
						: diffDays === 1
							? "tomorrow"
							: `in ${diffDays} days (${nextBirthday.format("D MMM")})`;
				await notifyUser({
					userId,
					eventId: "client_birthday",
					title: `${c.name}'s birthday is ${when}`,
					body: `Send ${c.name} a birthday note to stay top of mind.`,
					href: "/clients",
					entityType: "client",
					entityId: c.id,
					dedupeKey: `client_birthday:${c.id}:${nextBirthday.year()}`,
				});
			}
		}
	} catch (err) {
		console.error("Failed to sync time-based notifications", err);
	}
}
