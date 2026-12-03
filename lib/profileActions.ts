"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { joinName } from "@/lib/names";
import { nameSchemaParts } from "@/lib/nameSchema";
import { resolveNotificationPrefs, type NotificationPrefs } from "@/lib/notificationPrefs";
import { getCurrentUser } from "@/lib/session";
import { PROJECT_MEDIA_BUCKET, storageUrlFor } from "@/lib/storage";
import { removeStorageUrls } from "@/lib/storageServer";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

/** The signed-in person's own profile, avatar and notification choices (row-level security applies). */

export type ProfileResult = { ok: true } | { ok: false; message: string };
export type AvatarResult = { ok: true; avatarUrl: string } | { ok: false; message: string };

const AVATAR_MAX_BYTES = 900 * 1024;
const AVATAR_TYPES: Record<string, string> = {
	"image/webp": "webp",
	"image/png": "png",
	"image/jpeg": "jpg",
};

const profileSchema = z.object({
	...nameSchemaParts,
	phone: z.string().trim().max(40),
	emailSignature: z.string().trim().max(2000),
});

export async function updateProfile(input: z.input<typeof profileSchema>): Promise<ProfileResult> {
	const parsed = profileSchema.safeParse(input);
	if (!parsed.success) return { ok: false, message: parsed.error.issues[0].message };
	const user = await getCurrentUser();

	const fullName = joinName(parsed.data);
	const supabase = await createClient();
	const { error } = await supabase
		.from("profiles")
		.update({
			title: parsed.data.title,
			first_name: parsed.data.firstName,
			surname: parsed.data.surname,
			full_name: fullName,
			phone: parsed.data.phone,
			email_signature: parsed.data.emailSignature,
		})
		.eq("id", user.id);
	if (error) return { ok: false, message: error.message };

	if (hasAdminClient()) {
		const admin = createAdminClient();
		const { data: staff } = await admin
			.from("staff_members")
			.select("id")
			.eq("user_id", user.id)
			.eq("is_active", true)
			.maybeSingle();
		if (staff) {
			const patch: Record<string, string> = {
				title: parsed.data.title,
				first_name: parsed.data.firstName,
				surname: parsed.data.surname,
				full_name: fullName,
			};
			if (parsed.data.phone.trim()) patch.phone = parsed.data.phone.trim();
			const { error: staffSyncError } = await admin
				.from("staff_members")
				.update(patch)
				.eq("id", staff.id);
			if (staffSyncError?.code === "23505" && "phone" in patch) {
				delete patch.phone;
				await admin.from("staff_members").update(patch).eq("id", staff.id);
			}
			revalidatePath("/staff");
		}
	}

	revalidatePath("/", "layout");
	revalidatePath("/settings", "layout");
	revalidatePath("/team");
	return { ok: true };
}

/** Standalone profile picture upload or removal, independent of the other profile details. */
export async function saveProfileAvatarAction(formData: FormData): Promise<AvatarResult> {
	const user = await getCurrentUser();
	const supabase = await createClient();

	const file = formData.get("avatarFile");
	const remove = formData.get("avatar") === "remove";

	let uploadedPath: string | null = null;
	let nextAvatarUrl: string;

	if (file instanceof File && file.size > 0) {
		const ext = AVATAR_TYPES[file.type.toLowerCase()];
		if (!ext) return { ok: false, message: "Profile photos must be PNG, JPEG or WebP." };
		if (file.size > AVATAR_MAX_BYTES) {
			return { ok: false, message: "The cropped photo must be smaller than 900 KB." };
		}
		uploadedPath = `avatars/${user.id}_${Date.now()}.${ext}`;
		const { error: uploadError } = await supabase.storage
			.from(PROJECT_MEDIA_BUCKET)
			.upload(uploadedPath, file, { contentType: file.type });
		if (uploadError) {
			return { ok: false, message: `Couldn't upload the photo: ${uploadError.message}` };
		}
		nextAvatarUrl = storageUrlFor(uploadedPath);
	} else if (remove) {
		nextAvatarUrl = "";
	} else {
		return { ok: false, message: "Choose a profile photo first." };
	}

	const { data: before } = await supabase
		.from("profiles")
		.select("avatar_url")
		.eq("id", user.id)
		.maybeSingle();

	const { error } = await supabase
		.from("profiles")
		.update({ avatar_url: nextAvatarUrl })
		.eq("id", user.id);

	if (error) {
		if (uploadedPath) await supabase.storage.from(PROJECT_MEDIA_BUCKET).remove([uploadedPath]);
		return { ok: false, message: error.message };
	}

	const oldUrl = before?.avatar_url;
	if (oldUrl && oldUrl !== nextAvatarUrl) {
		await removeStorageUrls(supabase, [oldUrl], "avatars");
	}

	revalidatePath("/", "layout");
	revalidatePath("/settings", "layout");
	return { ok: true, avatarUrl: nextAvatarUrl };
}

export async function updateNotificationPrefs(prefs: NotificationPrefs): Promise<ProfileResult> {
	const user = await getCurrentUser();
	// Keeps only known events and true/false values
	const clean = resolveNotificationPrefs(prefs);

	const supabase = await createClient();
	const { error } = await supabase
		.from("profiles")
		.update({ notification_prefs: clean })
		.eq("id", user.id);
	if (error) return { ok: false, message: error.message };
	revalidatePath("/settings/notifications");
	return { ok: true };
}
