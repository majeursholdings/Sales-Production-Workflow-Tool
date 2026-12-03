/**
 * Access roles, as stored in public.app_role. The MD and GM are both
 * "superadmin": full access. Which of the two someone is lives in their job
 * title (profiles.job_title), used only for display.
 */
export const APP_ROLES = [
	"superadmin",
	"accounting",
	"procurement",
	"production",
	"production_team",
	"sales",
	"customer_care",
] as const;

export type AppRole = (typeof APP_ROLES)[number];

/** A superadmin's job title: Managing Director or General Manager. */
export const SUPERADMIN_TITLES = ["md", "gm"] as const;
export type SuperadminTitle = (typeof SUPERADMIN_TITLES)[number];

export function isSuperadminTitle(value: unknown): value is SuperadminTitle {
	return value === "md" || value === "gm";
}

/**
 * What people pick and see: each superadmin title, then the other roles. A
 * choice maps to a role plus, for superadmins, a job title (see accessFor).
 */
export const TEAM_ROLES = [
	"md",
	"gm",
	"accounting",
	"procurement",
	"production",
	"production_team",
	"sales",
	"customer_care",
] as const;

export type TeamRole = (typeof TEAM_ROLES)[number];

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
	md: "Managing Director",
	gm: "General Manager",
	accounting: "Accounting",
	procurement: "Procurement",
	production: "Production lead",
	production_team: "Production team",
	sales: "Sales",
	customer_care: "Customer care",
};

const SUPERADMIN_DESCRIPTION =
	"Superadmin. Full access to all modules, pricing, team & access, and company settings.";

export const TEAM_ROLE_DESCRIPTIONS: Record<TeamRole, string> = {
	md: SUPERADMIN_DESCRIPTION,
	gm: SUPERADMIN_DESCRIPTION,
	accounting: "Pricing rules, cost rates, staff payroll, invoices, payments, and audit logs.",
	procurement:
		"Materials, suppliers, stock receiving, purchase orders, custom cost requests, and adding or editing furniture templates.",
	production:
		"Job cards (create, assign, update), furniture templates (add, edit, delete), machines, and stock quantities (no prices).",
	production_team:
		"Works on the job cards they're assigned to: log time, finish steps, record redos, pick parts. Sees job cards, stock levels and furniture types, never prices.",
	sales: "Build and send quotes, manage clients, and view furniture templates.",
	customer_care: "Build and send quotes, manage clients, and view furniture templates.",
};

/** The role and job title a picked team role stands for. */
export function accessFor(teamRole: TeamRole): { role: AppRole; jobTitle: SuperadminTitle | null } {
	if (teamRole === "md" || teamRole === "gm") return { role: "superadmin", jobTitle: teamRole };
	return { role: teamRole, jobTitle: null };
}

/** The team role a role and job title show as. A superadmin without a title shows as MD. */
export function teamRoleOf(role: AppRole, jobTitle?: string | null): TeamRole {
	if (role === "superadmin") return isSuperadminTitle(jobTitle) ? jobTitle : "md";
	return role;
}

/** How a person's role reads on screen and in emails ("Managing Director", "Sales"). */
export function roleLabel(role: AppRole, jobTitle?: string | null): string {
	return TEAM_ROLE_LABELS[teamRoleOf(role, jobTitle)];
}

export function isTeamRole(value: unknown): value is TeamRole {
	return typeof value === "string" && (TEAM_ROLES as readonly string[]).includes(value);
}

export const APP_PERMISSIONS = [
	"users.manage",
	"materials.view",
	"materials.view_prices",
	"materials.edit",
	"templates.view",
	"templates.edit",
	"templates.delete",
	"pricing_rules.edit",
	"quotes.view",
	"quotes.view_prices",
	"quotes.create",
	"quotes.send_any",
	"costs.view_materials",
	"costs.view_full",
	"invoices.view",
	"invoices.send",
	"invoices.edit",
	"work_orders.view",
	"work_orders.edit_status",
	"work_orders.work",
	"materials.view_stock",
	"purchase_orders.view",
	"purchase_orders.edit",
	"audit_log.view",
	"settings.company",
] as const;

export type AppPermission = (typeof APP_PERMISSIONS)[number];

const ALL_PERMISSIONS: readonly AppPermission[] = APP_PERMISSIONS;

export const ROLE_PERMISSIONS: Record<AppRole, readonly AppPermission[]> = {
	superadmin: ALL_PERMISSIONS,
	accounting: [
		"materials.view",
		"materials.view_prices",
		"templates.view",
		"pricing_rules.edit",
		"quotes.view",
		"quotes.view_prices",
		"quotes.send_any",
		"costs.view_materials",
		"costs.view_full",
		"invoices.view",
		"invoices.send",
		"invoices.edit",
		"work_orders.view",
		"purchase_orders.view",
		"audit_log.view",
	],
	procurement: [
		"materials.view",
		"materials.view_prices",
		"materials.edit",
		"templates.view",
		"templates.edit",
		"quotes.view",
		"quotes.view_prices",
		"costs.view_materials",
		"work_orders.view",
		"purchase_orders.view",
		"purchase_orders.edit",
	],
	production: [
		"materials.view",
		"templates.view",
		"templates.edit",
		"templates.delete",
		"quotes.view",
		"work_orders.view",
		"work_orders.edit_status",
		"purchase_orders.view",
	],
	production_team: ["templates.view", "work_orders.work", "materials.view_stock"],
	sales: [
		"templates.view",
		"quotes.view",
		"quotes.view_prices",
		"quotes.create",
		"invoices.view",
		"invoices.send",
		"work_orders.view",
	],
	customer_care: [
		"templates.view",
		"quotes.view",
		"quotes.view_prices",
		"quotes.create",
		"invoices.view",
		"invoices.send",
		"work_orders.view",
	],
};

const ROLE_SET = new Set<string>(APP_ROLES);

export function isAppRole(value: unknown): value is AppRole {
	return typeof value === "string" && ROLE_SET.has(value);
}

/** The MD or GM: full access, and the only ones who manage the team. */
export function isSuperadmin(role: AppRole): boolean {
	return role === "superadmin";
}

export function hasPermission(role: AppRole, permission: AppPermission): boolean {
	return ROLE_PERMISSIONS[role].includes(permission);
}

/** Route prefixes restricted to specific roles. Longest/most-specific prefixes first. */
const ROUTE_ROLE_RULES: Array<{ prefix: string; roles: readonly AppRole[] }> = [
	// Company settings: superadmins change them; Accounting can view them (read-only in the UI)
	{ prefix: "/settings/company", roles: ["superadmin", "accounting"] },
	{ prefix: "/settings/documents", roles: ["superadmin", "accounting"] },
	{ prefix: "/settings/numbering", roles: ["superadmin", "accounting"] },
	{ prefix: "/settings/tax", roles: ["superadmin", "accounting"] },
	{ prefix: "/settings/trade", roles: ["superadmin", "accounting"] },
	{ prefix: "/settings/agent", roles: ["superadmin", "accounting"] },
	{ prefix: "/settings/sending", roles: ["superadmin", "accounting"] },
	{ prefix: "/team", roles: ["superadmin"] },
	{ prefix: "/ai-agent", roles: ["superadmin"] },
	{ prefix: "/pricing", roles: ["superadmin", "accounting"] },
	{ prefix: "/cost-rates", roles: ["superadmin", "accounting"] },
	{ prefix: "/staff", roles: ["superadmin", "accounting"] },
	{ prefix: "/finance", roles: ["superadmin", "accounting"] },
	{ prefix: "/invoices", roles: ["superadmin", "accounting"] },
	{ prefix: "/quotes", roles: ["superadmin", "accounting", "sales", "customer_care"] },
	{ prefix: "/clients", roles: ["superadmin", "accounting", "sales", "customer_care"] },
	{
		prefix: "/work-orders",
		roles: ["superadmin", "procurement", "production", "production_team"],
	},
	{
		prefix: "/furniture-types",
		roles: [
			"superadmin",
			"procurement",
			"production",
			"production_team",
			"sales",
			"customer_care",
		],
	},
	{ prefix: "/machines", roles: ["superadmin", "procurement", "production"] },
	{
		prefix: "/inventory",
		roles: ["superadmin", "accounting", "procurement", "production", "production_team"],
	},
	{ prefix: "/cost-requests", roles: ["superadmin", "procurement", "sales", "customer_care"] },
	{ prefix: "/suppliers", roles: ["superadmin", "procurement"] },
	{ prefix: "/purchase-orders", roles: ["superadmin", "accounting", "procurement"] },
];

export function canAccessRoute(role: AppRole, pathname: string): boolean {
	const rule = ROUTE_ROLE_RULES.find(
		({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`),
	);
	if (!rule) return true;
	return rule.roles.includes(role);
}
