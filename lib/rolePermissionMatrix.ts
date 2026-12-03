import type { AppPermission, AppRole } from "@/lib/roles";

/** Role groups shown as columns in "What each role can do". Customer care and Sales share a column. */
export const MATRIX_ROLE_GROUPS = [
	"MD & GM",
	"Accounting",
	"Customer care & sales",
	"Procurement",
	"Production lead",
	"Production team",
] as const;

const GROUP_REPRESENTATIVE_ROLES: readonly (readonly AppRole[])[] = [
	["superadmin"],
	["accounting"],
	["customer_care", "sales"],
	["procurement"],
	["production"],
	["production_team"],
];

const YES = "Yes";
const NO = "—";

export type RoleMatrixRow = {
	permission: string;
	/** One entry per MATRIX_ROLE_GROUPS column, in the same order. */
	access: readonly [string, string, string, string, string, string];
};

type RolePermissionLookup = Partial<Record<AppRole, ReadonlySet<AppPermission>>>;

type RuleEvaluator = (has: (permission: AppPermission) => boolean) => string;

const MATRIX_RULES: readonly { permission: string; evaluate: RuleEvaluator }[] = [
	{
		permission: "See all quotes",
		evaluate: (has) =>
			has("quotes.send_any") ? YES : has("quotes.create") ? "View only, with creator" : NO,
	},
	{
		permission: "Create and send quotes",
		evaluate: (has) => (has("quotes.create") ? YES : has("quotes.send_any") ? "Send only" : NO),
	},
	{
		permission: "See part costs and margins",
		evaluate: (has) =>
			has("costs.view_full") || has("costs.view_materials")
				? YES
				: has("quotes.view_prices")
					? "On their quotes"
					: NO,
	},
	{
		permission: "Edit part costs",
		evaluate: (has) => (has("materials.edit") ? YES : NO),
	},
	{
		permission: "Set markups and ceilings",
		evaluate: (has) => (has("pricing_rules.edit") ? YES : NO),
	},
	{
		permission: "Set VAT and deposit %",
		evaluate: (has) => (has("settings.company") ? YES : NO),
	},
	{
		permission: "Change quote validity",
		evaluate: (has) => (has("settings.company") ? YES : NO),
	},
	{
		permission: "Record deposits and payments",
		evaluate: (has) => (has("invoices.edit") ? YES : NO),
	},
	{
		permission: "See job cards",
		evaluate: (has) => {
			if (has("work_orders.work") && !has("work_orders.view")) return "Specs and quantities";
			if (!has("work_orders.view")) return NO;
			if (has("settings.company")) return YES;
			if (has("work_orders.edit_status")) return "Specs and quantities";
			if (has("purchase_orders.edit")) return "Shortfalls";
			return NO;
		},
	},
	{
		permission: "Update job cards",
		evaluate: (has) =>
			has("work_orders.edit_status")
				? YES
				: has("work_orders.work")
					? "Assigned to them"
					: NO,
	},
	{
		permission: "See furniture types",
		evaluate: (has) => {
			if (!has("templates.view")) return NO;
			if (has("settings.company") || (has("templates.edit") && has("costs.view_materials"))) {
				return YES;
			}
			if (has("quotes.create")) return "View, with costs";
			if (has("work_orders.edit_status") || has("work_orders.work")) return "View, no costs";
			return NO;
		},
	},
	{
		permission: "Add and edit furniture types",
		evaluate: (has) => {
			if (!has("templates.edit")) return NO;
			return has("settings.company") || has("costs.view_materials") ? YES : "Yes, no costs";
		},
	},
	{
		permission: "Delete furniture types",
		evaluate: (has) => (has("templates.delete") ? YES : NO),
	},
	{
		permission: "See invoices",
		evaluate: (has) =>
			has("invoices.edit") ? YES : has("invoices.view") ? "For their quotes" : NO,
	},
	{
		permission: "Create a new quote version",
		evaluate: (has) =>
			has("quotes.send_any") || has("invoices.edit")
				? YES
				: has("quotes.create")
					? "Own quotes"
					: NO,
	},
	{
		permission: "Manage people and roles",
		evaluate: (has) => (has("users.manage") ? YES : NO),
	},
];

/**
 * Builds the "What each role can do" table from live `public.role_permissions` rows.
 * Groups roles that share a column (MD & GM; Customer care & Sales).
 */
export function buildRoleMatrix(permissionsByRole: RolePermissionLookup): RoleMatrixRow[] {
	return MATRIX_RULES.map(({ permission, evaluate }) => {
		const access = GROUP_REPRESENTATIVE_ROLES.map((roles) => {
			const merged = new Set<AppPermission>();
			for (const role of roles) {
				const perms = permissionsByRole[role];
				if (!perms) continue;
				for (const p of perms) merged.add(p);
			}
			return evaluate((p) => merged.has(p));
		}) as [string, string, string, string, string, string];

		return { permission, access };
	});
}
