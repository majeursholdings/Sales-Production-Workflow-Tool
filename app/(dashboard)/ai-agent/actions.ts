"use server";

import { revalidatePath } from "next/cache";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import {
	PROJECT_MEDIA_BUCKET,
	isValidStorageUrl,
	objectPathFromUrl,
	storageUrlFor,
} from "@/lib/storage";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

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
