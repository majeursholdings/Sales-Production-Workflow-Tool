import { syncTimeBasedNotifications, type AppNotification } from "@/lib/notifications";
import { getCurrentUser } from "@/lib/session";
import { createClient } from "@/utils/supabase/server";

/** Loads the signed-in user's notifications (newest first), syncing any due reminders first. */
export async function getNotifications(limit = 50): Promise<AppNotification[]> {
	const user = await getCurrentUser();
	await syncTimeBasedNotifications(user.id);

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("notifications")
		.select("id, event_id, title, body, href, entity_type, entity_id, read_at, created_at")
		.eq("user_id", user.id)
		.order("created_at", { ascending: false })
		.limit(limit);

	if (error) {
		throw new Error(`Failed to load notifications: ${error.message}`);
	}

	return (data ?? []).map((row) => ({
		id: row.id as string,
		eventId: row.event_id as string,
		title: row.title as string,
		body: (row.body as string) ?? "",
		href: (row.href as string) ?? "",
		entityType: (row.entity_type as string) ?? "",
		entityId: (row.entity_id as string) ?? "",
		readAt: (row.read_at as string | null) ?? null,
		createdAt: row.created_at as string,
	}));
}
