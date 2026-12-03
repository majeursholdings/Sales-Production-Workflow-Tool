/**
 * Returns a same-origin path for a `next` redirect parameter, or `fallback`.
 * Rejects protocol-relative (`//`), backslash (`/\evil.com`) and control-character
 * tricks that browsers would otherwise resolve to another origin.
 */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
	if (
		!next ||
		!next.startsWith("/") ||
		next.startsWith("//") ||
		next.includes("\\") ||
		/[\u0000-\u001f\u007f]/.test(next)
	) {
		return fallback;
	}
	try {
		const base = "https://app.invalid";
		const resolved = new URL(next, base);
		if (resolved.origin !== base) return fallback;
		return `${resolved.pathname}${resolved.search}${resolved.hash}`;
	} catch {
		return fallback;
	}
}
