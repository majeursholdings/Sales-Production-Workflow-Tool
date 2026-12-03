"use server";

import dayjs from "dayjs";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, type ActionResult } from "@/lib/actionResult";
import { getCurrentUser } from "@/lib/session";
import { createClient } from "@/utils/supabase/server";

const idSchema = z.uuid("Invalid notification.");

export async function markNotificationReadAction(id: string): Promise<ActionResult> {
	const user = await getCurrentUser();
	const parsed = idSchema.safeParse(id);
	if (!parsed.success) return fail("Invalid notification.");
	const supabase = await createClient();

	const { error } = await supabase
		.from("notifications")
		.update({ read_at: dayjs().toISOString() })
		.eq("id", parsed.data)
		.eq("user_id", user.id)
		.is("read_at", null);

	if (error) return fail(error.message);
	revalidatePath("/notifications");
	revalidatePath("/", "layout");
	return { ok: true };
}

export async function markAllNotificationsReadAction(): Promise<ActionResult> {
	const user = await getCurrentUser();
	const supabase = await createClient();

	const { error } = await supabase
		.from("notifications")
		.update({ read_at: dayjs().toISOString() })
		.eq("user_id", user.id)
		.is("read_at", null);

	if (error) return fail(error.message);
	revalidatePath("/notifications");
	revalidatePath("/", "layout");
	return { ok: true };
}

export async function deleteNotificationAction(id: string): Promise<ActionResult> {
	const user = await getCurrentUser();
	const parsed = idSchema.safeParse(id);
	if (!parsed.success) return fail("Invalid notification.");
	const supabase = await createClient();

	const { error } = await supabase
		.from("notifications")
		.delete()
		.eq("id", parsed.data)
		.eq("user_id", user.id);

	if (error) return fail(error.message);
	revalidatePath("/notifications");
	revalidatePath("/", "layout");
	return { ok: true };
}
