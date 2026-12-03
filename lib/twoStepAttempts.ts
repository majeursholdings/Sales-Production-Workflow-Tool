import { createAdminClient } from "@/utils/supabase/admin";

/**
 * Limits two-step code guesses: 5 per person per 15 minutes (see
 * claim_two_step_attempt). An attempt is taken before the code is checked, so
 * parallel requests can't get around the limit; a correct code clears the count.
 *
 * Server-only. Deliberately not a "use server" file: these take a user id, so
 * they must never be callable from the browser.
 */

/** Takes an attempt. Returns why the code can't be checked now, or null if it can. */
export async function claimCodeAttempt(userId: string): Promise<string | null> {
	const { data, error } = await createAdminClient().rpc("claim_two_step_attempt", {
		p_user_id: userId,
	});
	// Fail closed: if the limit can't be checked, don't check the code either.
	if (error) return "Couldn't check your code. Try again.";

	const result = data as { allowed?: boolean; retryAt?: string | null };
	if (result?.allowed) return null;
	const minutes = result?.retryAt
		? Math.max(1, Math.ceil((new Date(result.retryAt).getTime() - Date.now()) / 60_000))
		: 15;
	return `Too many incorrect codes. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

/** A correct code ends the count. */
export async function clearCodeAttempts(userId: string) {
	await createAdminClient().rpc("clear_two_step_attempts", { p_user_id: userId });
}
