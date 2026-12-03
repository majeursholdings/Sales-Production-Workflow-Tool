import type { AppRole } from "@/lib/roles";
import {
	Armchair,
	Bot,
	Calculator,
	Cog,
	FileText,
	LayoutDashboard,
	MessageSquare,
	Package,
	Receipt,
	ShieldCheck,
	ShoppingBag,
	Tag,
	TrendingUp,
	Truck,
	UserPlus,
	Users,
	Wrench,
	type LucideIcon,
} from "lucide-react";

export type NavKey =
	| "dashboard"
	| "quotes"
	| "clients"
	| "finance"
	| "invoices"
	| "workOrders"
	| "types"
	| "machines"
	| "inventory"
	| "requests"
	| "suppliers"
	| "purchaseOrders"
	| "pricing"
	| "costs"
	| "staff"
	| "team"
	| "aiAgent";

export type NavItem = {
	label: string;
	/** Short label for the mobile tab bar. */
	shortLabel: string;
	href: string;
	icon: LucideIcon;
};

// TODO: confirm these hrefs against the real route structure as pages are added.
export const NAV_ITEMS: Record<NavKey, NavItem> = {
	dashboard: { label: "Dashboard", shortLabel: "Home", href: "/", icon: LayoutDashboard },
	quotes: { label: "Quotes", shortLabel: "Quotes", href: "/quotes", icon: FileText },
	clients: { label: "Clients", shortLabel: "Clients", href: "/clients", icon: Users },
	finance: {
		label: "Revenue & expenses",
		shortLabel: "Finance",
		href: "/finance",
		icon: TrendingUp,
	},
	invoices: { label: "Invoices", shortLabel: "Invoices", href: "/invoices", icon: Receipt },
	workOrders: { label: "Job cards", shortLabel: "Job cards", href: "/work-orders", icon: Wrench },
	types: {
		label: "Furniture types",
		shortLabel: "Furniture",
		href: "/furniture-types",
		icon: Armchair,
	},
	machines: { label: "Machines", shortLabel: "Machines", href: "/machines", icon: Cog },
	inventory: {
		label: "Inventory & parts",
		shortLabel: "Stock",
		href: "/inventory",
		icon: Package,
	},
	requests: {
		label: "Cost requests",
		shortLabel: "Requests",
		href: "/cost-requests",
		icon: MessageSquare,
	},
	suppliers: { label: "Suppliers", shortLabel: "Suppliers", href: "/suppliers", icon: Truck },
	purchaseOrders: {
		label: "Purchase orders",
		shortLabel: "POs",
		href: "/purchase-orders",
		icon: ShoppingBag,
	},
	pricing: { label: "Pricing & margins", shortLabel: "Pricing", href: "/pricing", icon: Tag },
	costs: { label: "Cost rates", shortLabel: "Costs", href: "/cost-rates", icon: Calculator },
	staff: { label: "Staff", shortLabel: "Staff", href: "/staff", icon: UserPlus },
	team: { label: "Team & access", shortLabel: "Team", href: "/team", icon: ShieldCheck },
	aiAgent: { label: "AI agent", shortLabel: "AI agent", href: "/ai-agent", icon: Bot },
};

export type NavGroup = { label: string; keys: NavKey[] };

/** Group label "" = unlabelled overview group. */
export const NAV_GROUPS: NavGroup[] = [
	{ label: "", keys: ["dashboard"] },
	{ label: "Sales", keys: ["quotes", "clients"] },
	{ label: "Finance", keys: ["finance", "invoices"] },
	{ label: "Production", keys: ["workOrders", "types", "machines"] },
	{ label: "Stock & purchasing", keys: ["inventory", "requests", "suppliers", "purchaseOrders"] },
	{ label: "Admin", keys: ["pricing", "costs", "staff", "team", "aiAgent"] },
];

const ALL_KEYS = Object.keys(NAV_ITEMS) as NavKey[];

const QUOTE_MAKER_ACCESS: { allowed: NavKey[]; tabs: NavKey[] } = {
	allowed: ["dashboard", "quotes", "clients", "types"],
	tabs: ["dashboard", "quotes", "clients", "types"],
};

/** What each role sees in the navigation. */
const ROLE_ACCESS: Record<AppRole, { allowed: NavKey[]; tabs: NavKey[] }> = {
	superadmin: {
		allowed: ALL_KEYS,
		tabs: ["dashboard", "quotes", "finance", "workOrders"],
	},
	accounting: {
		allowed: [
			"dashboard",
			"quotes",
			"clients",
			"finance",
			"invoices",
			"inventory",
			"purchaseOrders",
			"pricing",
			"costs",
			"staff",
		],
		tabs: ["dashboard", "quotes", "finance", "invoices"],
	},
	procurement: {
		allowed: [
			"dashboard",
			"workOrders",
			"types",
			"machines",
			"inventory",
			"requests",
			"suppliers",
			"purchaseOrders",
		],
		tabs: ["dashboard", "requests", "inventory", "purchaseOrders"],
	},
	production: {
		allowed: ["dashboard", "workOrders", "types", "machines", "inventory"],
		tabs: ["dashboard", "workOrders", "types", "inventory"],
	},
	production_team: {
		allowed: ["dashboard", "workOrders", "types", "inventory"],
		tabs: ["dashboard", "workOrders", "types", "inventory"],
	},
	sales: QUOTE_MAKER_ACCESS,
	customer_care: QUOTE_MAKER_ACCESS,
};

export function getNavForRole(role: AppRole) {
	const access = ROLE_ACCESS[role];
	const groups = NAV_GROUPS.map((g) => ({
		label: g.label,
		keys: g.keys.filter((k) => access.allowed.includes(k)),
	})).filter((g) => g.keys.length > 0);
	const tabs = access.tabs.filter((k) => access.allowed.includes(k));
	return { groups, tabs };
}

export function isActive(pathname: string, href: string) {
	return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}
