import { isSuperadmin, type AppRole } from "@/lib/roles";
import { createAdminClient } from "@/utils/supabase/admin";

/**
 * Daily parts-agent runs per person (see claim_ai_agent_run). The MD and GM
 * aren't limited: they set the policy and approve requests for more.
 *
 * Server-only. Deliberately not a "use server" file: these take a user id, so
 * they must never be callable from the browser.
 */

export const AI_AGENT_DAILY_RUNS = 10;
/** Runs an approved request adds for the rest of that day. */
export const AI_AGENT_EXTRA_RUNS = 10;

export const AI_AGENT_LIMIT_MESSAGE = `You've used today's ${AI_AGENT_DAILY_RUNS} AI agent runs. Ask the MD or GM for more, or try again tomorrow.`;

export function hasUnlimitedAgentRuns(role: AppRole): boolean {
	return isSuperadmin(role);
}

/** Today's date in Lagos (YYYY-MM-DD), the day the limit counts in. */
export { lagosToday } from "@/lib/lagosTime";

export type AgentUsage = { used: number; allowance: number; pending: boolean };

/** Takes one run. Fails closed: if the limit can't be checked, the run doesn't start. */
export async function claimAgentRun(
	userId: string,
): Promise<{ ok: true } | { ok: false; limitReached: boolean; message: string }> {
	const { data, error } = await createAdminClient().rpc("claim_ai_agent_run", {
		p_user_id: userId,
		p_daily_limit: AI_AGENT_DAILY_RUNS,
	});
	if (error) {
		return { ok: false, limitReached: false, message: "Couldn't start the agent. Try again." };
	}
	const result = data as { allowed?: boolean };
	return result?.allowed
		? { ok: true }
		: { ok: false, limitReached: true, message: AI_AGENT_LIMIT_MESSAGE };
}

/** Gives back a run that didn't produce a result. */
export async function refundAgentRun(userId: string) {
	await createAdminClient().rpc("refund_ai_agent_run", { p_user_id: userId });
}

export async function agentUsageToday(userId: string): Promise<AgentUsage | null> {
	const { data, error } = await createAdminClient().rpc("ai_agent_usage_today", {
		p_user_id: userId,
		p_daily_limit: AI_AGENT_DAILY_RUNS,
	});
	if (error || !data) return null;
	const raw = data as { used?: number; allowance?: number; pending?: boolean };
	return {
		used: Number(raw.used ?? 0),
		allowance: Number(raw.allowance ?? AI_AGENT_DAILY_RUNS),
		pending: raw.pending === true,
	};
}
