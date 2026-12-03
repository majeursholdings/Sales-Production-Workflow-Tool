"use server";

import { z } from "zod";
import { fail, userWith, type ActionResult } from "@/lib/actionResult";
import {
	AI_AGENT_EXTRA_RUNS,
	agentUsageToday,
	claimAgentRun,
	hasUnlimitedAgentRuns,
	lagosToday,
	refundAgentRun,
} from "@/lib/aiAgentLimit";
import type { DesignResult } from "@/lib/customDesign";
import { notifyUser } from "@/lib/notifications";
import { runPartsAgent } from "@/lib/partsAgent";
import { isValidStorageUrl, MAX_PHOTOS_PER_UPLOAD } from "@/lib/storage";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const buildSchema = z
	.object({
		scope: z.enum(["new", "addition"]),
		targetId: z.uuid().nullable().default(null),
		images: z
			.array(
				z.object({
					src: z
						.string()
						.trim()
						.refine((u) => isValidStorageUrl(u, "cost-requests"), "Invalid photo URL."),
					alt: z.string().trim().max(200).default(""),
				}),
			)
			.min(1, "Add at least one photo. The agent builds the parts list from what it can see.")
			.max(MAX_PHOTOS_PER_UPLOAD, `Add up to ${MAX_PHOTOS_PER_UPLOAD} photos.`),
		description: z.string().trim().max(2000).default(""),
		size: z.string().trim().max(120).default(""),
		quantity: z.number().int().positive("Quantity must be at least 1").max(999),
	})
	.refine((v) => v.scope === "new" || v.targetId, {
		message: "Pick the piece this adds to.",
		path: ["targetId"],
	});

export type BuildPartsList = z.input<typeof buildSchema>;

/** A failed build; `limitReached` when today's runs are used up, so the page can offer to ask for more. */
export type BuildPartsListResult =
	ActionResult<DesignResult> | { ok: false; message: string; limitReached: true };

/**
 * Sends the client's photos and notes to the parts agent and returns its parts list.
 * Counts against the person's daily runs (not the MD or GM); a failed run is given back.
 */
export async function buildPartsListAction(raw: BuildPartsList): Promise<BuildPartsListResult> {
	const actor = await userWith("quotes.create");
	if (!actor) return fail("You don't have permission to build custom designs.");
	const parsed = buildSchema.safeParse(raw);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the form.");
	const r = parsed.data;

	let target: { id: string; name: string; categoryId: string } | null = null;
	if (r.scope === "addition" && r.targetId) {
		const supabase = await createClient();
		const { data, error } = await supabase
			.from("furniture_types")
			.select("id, name, category_id")
			.eq("id", r.targetId)
			.maybeSingle();
		if (error) return fail(error.message);
		if (!data) return fail("That furniture type no longer exists. Pick another.");
		target = {
			id: data.id as string,
			name: data.name as string,
			categoryId: data.category_id as string,
		};
	}

	const limited = !hasUnlimitedAgentRuns(actor.roleKey);
	if (limited) {
		const claim = await claimAgentRun(actor.id);
		if (!claim.ok) {
			return claim.limitReached
				? { ok: false, message: claim.message, limitReached: true }
				: fail(claim.message);
		}
	}

	const result = await runPartsAgent({
		scope: r.scope,
		target,
		images: r.images,
		description: r.description,
		size: r.size,
		quantity: r.quantity,
		actor: { id: actor.id, name: actor.name },
	});
	if (!result.ok && limited) await refundAgentRun(actor.id);
	return result;
}

/** At the daily limit: asks the MD and GM for more runs today. */
export async function requestMoreAgentRunsAction(rawNote: string): Promise<ActionResult> {
	const actor = await userWith("quotes.create");
	if (!actor) return fail("You don't have permission to build custom designs.");
	if (hasUnlimitedAgentRuns(actor.roleKey)) return fail("Your runs aren't limited.");
	const note = z
		.string()
		.trim()
		.max(500, "Keep the note under 500 characters.")
		.safeParse(rawNote);
	if (!note.success) return fail(note.error.issues[0]?.message ?? "Invalid note.");

	const usage = await agentUsageToday(actor.id);
	if (!usage) return fail("Couldn't check today's runs. Try again.");
	if (usage.pending)
		return fail("You've already asked for more runs today. The MD or GM will reply.");
	if (usage.used < usage.allowance) {
		return fail(`You still have ${usage.allowance - usage.used} runs left today.`);
	}

	const admin = createAdminClient();
	const { data: request, error } = await admin
		.from("ai_agent_run_requests")
		.insert({
			user_id: actor.id,
			user_name: actor.name,
			day: lagosToday(),
			extra_runs: AI_AGENT_EXTRA_RUNS,
			note: note.data,
		})
		.select("id")
		.single();
	if (error) {
		return fail(
			error.code === "23505"
				? "You've already asked for more runs today. The MD or GM will reply."
				: "Couldn't send your request. Try again.",
		);
	}

	const { data: approvers } = await admin
		.from("user_roles")
		.select("user_id")
		.in("role", ["superadmin"]);
	await Promise.all(
		(approvers ?? []).map((row) =>
			notifyUser({
				userId: row.user_id as string,
				eventId: "ai_runs_requested",
				title: `${actor.name} asks for more AI agent runs`,
				body: note.data
					? `${AI_AGENT_EXTRA_RUNS} more today: "${note.data}"`
					: `${AI_AGENT_EXTRA_RUNS} more runs today.`,
				href: "/ai-agent",
				entityType: "ai_agent_run_request",
				entityId: request.id as string,
			}),
		),
	);
	return { ok: true };
}
