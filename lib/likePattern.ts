/**
 * A pattern for `.filter(column, "imatch", …)` that matches exactly `value`, ignoring case.
 *
 * Use this instead of `.ilike(column, value)` for "same text, any case"
 * checks: in ILIKE `%` and `_` are wildcards (so `john_smith@co.com` also
 * matched `john.smith@co.com`), and PostgREST turns every `*` into `%` before
 * the database sees it, so `*` can't be escaped there. A regular expression
 * anchored at both ends, with every special character escaped, has no such gaps.
 */
export function exactIMatch(value: string): string {
	return `^${value.replace(/[\\^$.|?*+()[\]{}]/g, (char) => `\\${char}`)}$`;
}
