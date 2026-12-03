"use server";

import { isSuperadmin } from "@/lib/roles";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import { lagosToday } from "@/lib/aiAgentLimit";
import { notifyUser } from "@/lib/notifications";
import { getCurrentUser } from "@/lib/session";
import {
	PROJECT_MEDIA_BUCKET,
	isValidStorageUrl,
	objectPathFromUrl,
	storageUrlFor,
} from "@/lib/storage";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const UNUSED_PHOTO_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** Deletes an uploaded custom-design photo that isn't referenced by any run or cost request. */
export async function deleteUnusedAgentAssetAction(objectPath: string): Promise<ActionResult> {
	const actor = await userWith("settings.company");
	if (!actor) return fail("Only the MD or GM can remove AI agent assets.");

	const url = storageUrlFor(objectPath);
	const cleanPath = objectPathFromUrl(url);
	if (!cleanPath || !isValidStorageUrl(url, "cost-requests")) {
		return fail("Invalid asset path.");
	}

	const admin = createAdminClient();
	const [runsCheck, requestsCheck] = await Promise.all([
		admin
			.from("ai_agent_runs")
			.select("id", { count: "exact", head: true })
			.contains("images", [{ src: url }]),
		admin
			.from("cost_request_images")
			.select("id", { count: "exact", head: true })
			.eq("src", url),
	]);

	if (runsCheck.error) return fail(runsCheck.error.message);
	if (requestsCheck.error) return fail(requestsCheck.error.message);

	if ((runsCheck.count ?? 0) > 0 || (requestsCheck.count ?? 0) > 0) {
		return fail("This photo is linked to an agent run or cost request and can't be deleted.");
	}

	// A photo uploaded moments ago may belong to a run or request still being
	// made, so only photos older than a day can go.
	const slash = cleanPath.lastIndexOf("/");
	const { data: found, error: findError } = await admin.storage
		.from(PROJECT_MEDIA_BUCKET)
		.list(cleanPath.slice(0, slash), { search: cleanPath.slice(slash + 1), limit: 1 });
	if (findError) return fail(findError.message);
	const object = found?.find((f) => f.name === cleanPath.slice(slash + 1));
	if (!object) return fail("That photo no longer exists.");
	const uploadedAt = Date.parse(object.created_at ?? "");
	if (!Number.isFinite(uploadedAt) || Date.now() - uploadedAt < UNUSED_PHOTO_MIN_AGE_MS) {
		return fail(
			"This photo was uploaded in the last day and may still be in use. Try again tomorrow.",
		);
	}

	const { error } = await admin.storage.from(PROJECT_MEDIA_BUCKET).remove([cleanPath]);
	if (error) return fail(error.message);

	const supabase = await createClient();
	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: "ai_agent.asset_deleted",
		entity_type: "storage_object",
		entity_id: cleanPath,
	});

	revalidatePath("/ai-agent");
	return { ok: true };
}

/** MD or GM: approves (adds the extra runs for that day) or declines a request for more runs. */
export async function decideAgentRunRequestAction(
	rawId: string,
	approve: boolean,
): Promise<ActionResult> {
	const actor = await getCurrentUser();
	if (!isSuperadmin(actor.roleKey)) {
		return fail("Only the MD or GM can decide requests for more runs.");
	}
	const id = z.uuid().safeParse(rawId);
	if (!id.success || typeof approve !== "boolean") return fail("Invalid request.");

	const admin = createAdminClient();
	const { data: request, error } = await admin
		.from("ai_agent_run_requests")
		.update({
			status: approve ? "approved" : "declined",
			decided_by: actor.id,
			decided_by_name: actor.name,
			decided_at: new Date().toISOString(),
		})
		.eq("id", id.data)
		.eq("status", "pending")
		.select("user_id, extra_runs, day")
		.maybeSingle();
	if (error) return fail(error.message);
	if (!request) return fail("This request was already decided. Refresh to see it.");

	const forToday = request.day === lagosToday();
	await notifyUser({
		userId: request.user_id as string,
		eventId: "ai_runs_decided",
		title: approve
			? `${actor.name} gave you ${request.extra_runs} more AI agent runs`
			: `${actor.name} declined more AI agent runs`,
		body: approve
			? forToday
				? "You can run the agent again today."
				: "They were for the day you asked, which has passed. Ask again if you still need them."
			: "Your daily runs reset tomorrow.",
		href: "/furniture-types/custom-design",
		entityType: "ai_agent_run_request",
		entityId: id.data,
	});

	const supabase = await createClient();
	await supabase.from("audit_logs").insert({
		actor_id: actor.id,
		action: approve ? "ai_agent.runs_approved" : "ai_agent.runs_declined",
		entity_type: "ai_agent_run_request",
		entity_id: id.data,
		new_values: { user_id: request.user_id, extra_runs: request.extra_runs, day: request.day },
	});

	revalidatePath("/ai-agent");
	return { ok: true };
}
