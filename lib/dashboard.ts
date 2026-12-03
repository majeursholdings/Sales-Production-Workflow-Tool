import dayjs from "dayjs";
import type { BadgeVariant } from "@/components/common/badge";
import type { OverviewItem } from "@/components/common/overViewCard";
import { ageLabel } from "@/lib/costRequests";
import { formatNaira } from "@/lib/currency";
import { getInvoices } from "@/lib/data/invoices";
import { getInventory, getPurchaseOrders } from "@/lib/data/procurement";
import { balanceOf, statusOf as invoiceStatusOf, type Invoice } from "@/lib/invoices";
import { shortfallsOf, stockFlag, type Inventory } from "@/lib/inventory";
import { STEP_NAMES, type DeliveryState, type StepStatus } from "@/lib/jobCards";
import { poTotal, type PurchaseOrder } from "@/lib/purchaseOrders";
import { QUOTE_STATUS, type QuoteStatus } from "@/lib/quotes";
import { canAccessRoute, type AppRole } from "@/lib/roles";
import { createClient } from "@/utils/supabase/server";

export type AttentionItem = {
	id: string;
	tag: string;
	tone: BadgeVariant;
	title: string;
	detail: string;
	/** Where the button goes. Ignored when `followUp` is set. */
	cta: string;
	href: string;
	/** A client to follow up with: the button becomes an Email / WhatsApp / Call menu. */
	followUp?: {
		quoteNumber: string;
		client: string;
		email: string;
		whatsapp: string;
		phone: string;
		phoneLabel?: string;
		subject: string;
		message: string;
	};
};

export type ProductionRow = {
	id: string;
	href?: string;
	client: string;
	items: string;
	stage: { label: string; tone: BadgeVariant };
	due: string;
};

export type DeliveryItem = {
	id: string;
	href?: string;
	date: string;
	tone: BadgeVariant;
	client: string;
	detail: string;
};
export type PipelineRow = { label: string; amount: number; tone: BadgeVariant };
export type FeedItem = { id: string; href?: string; who: string; text: string; when: string };

export type DashboardData = {
	/** Today, e.g. "Wednesday, 25 November 2026". */
	dateLabel: string;
	/** What this role's figures cover, shown after the date. */
	scope: string;
	overview: OverviewItem[];
	attention: AttentionItem[];
	/** Job cards in production. Left out for roles that don't work with them. */
	production?: ProductionRow[];
	/** Whether the signed-in role can open /work-orders. */
	canOpenWorkOrders: boolean;
	deliveries?: DeliveryItem[];
	pipeline?: PipelineRow[];
	feed: FeedItem[];
};

type View = "all" | "care" | "sales" | "acct" | "proc" | "prod";

const VIEW_OF: Record<AppRole, View> = {
	superadmin: "all",
	accounting: "acct",
	procurement: "proc",
	production: "prod",
	production_team: "prod",
	sales: "sales",
	customer_care: "care",
};

const SCOPE: Record<View, string> = {
	all: "All teams",
	care: "Your quotes and clients",
	proc: "Stock, costs and purchase orders",
	sales: "Your quotes and clients",
	acct: "Payments and rates",
	prod: "Workshop and deliveries",
};

type DashQuote = {
	number: string;
	client: string;
	items: string;
	total: number;
	depositRate: number;
	status: QuoteStatus;
	effectiveStatus: QuoteStatus;
	createdBy: string | null;
	createdByName: string;
	createdAt: string;
	validUntil: string;
	email: string;
	phone: string;
	phoneKey: string;
};

/**
 * Computes live status for sent/expiring quotes based on `valid_until`,
 * since no background job flips quotes to `expiring` or `expired` automatically.
 */
function effectiveQuoteStatus(
	status: QuoteStatus,
	validUntil: string,
	today: dayjs.Dayjs,
): QuoteStatus {
	if (status !== "sent" && status !== "expiring") return status;
	const days = dayjs(validUntil).startOf("day").diff(today, "day");
	if (days < 0) return "expired";
	if (days <= 7) return "expiring";
	return "sent";
}

async function getDashQuotes(today: dayjs.Dayjs, createdBy?: string): Promise<DashQuote[]> {
	const supabase = await createClient();
	let query = supabase
		.from("quotes")
		.select(
			"quote_number, client_name, items_summary, total_ngn, deposit_rate, status, created_by, created_by_name, created_at, valid_until, clients(email, phone, phone_key)",
		)
		.order("created_at", { ascending: false });
	if (createdBy) query = query.eq("created_by", createdBy);
	const { data, error } = await query;
	if (error) throw new Error(`Failed to load quotes: ${error.message}`);

	return (data ?? []).map((row) => {
		const client = (Array.isArray(row.clients) ? row.clients[0] : row.clients) as {
			email: string | null;
			phone: string | null;
			phone_key: string | null;
		} | null;
		const status = row.status as QuoteStatus;
		return {
			number: row.quote_number,
			client: row.client_name,
			items: row.items_summary ?? "",
			total: Number(row.total_ngn),
			depositRate: Number(row.deposit_rate),
			status,
			effectiveStatus: effectiveQuoteStatus(status, row.valid_until, today),
			createdBy: row.created_by,
			createdByName: row.created_by_name || "Staff",
			createdAt: row.created_at,
			validUntil: row.valid_until,
			email: client?.email?.trim() ?? "",
			phone: client?.phone?.trim() ?? "",
			phoneKey: client?.phone_key?.trim() ?? "",
		};
	});
}

type DashActiveJobCard = {
	id: string;
	client: string;
	items: string;
	due: string;
	deliveryState: DeliveryState;
	steps: { status: StepStatus }[];
};

/** Only open job cards and their step statuses (avoids loading closed cards, time logs, parts and redos). */
async function getDashActiveJobCards(): Promise<DashActiveJobCard[]> {
	const supabase = await createClient();
	const { data, error } = await supabase
		.from("job_cards")
		.select(
			"number, client_name, items_summary, due, delivery_state, job_card_steps(step_index, status)",
		)
		.eq("closed", false)
		.order("due", { ascending: true });
	if (error) throw new Error(`Failed to load active job cards: ${error.message}`);

	return (
		(data ?? []) as unknown as {
			number: string;
			client_name: string;
			items_summary: string;
			due: string;
			delivery_state: DeliveryState;
			job_card_steps: { step_index: number; status: StepStatus }[] | null;
		}[]
	).map((row) => {
		const rawSteps = row.job_card_steps ?? [];
		return {
			id: row.number,
			client: row.client_name,
			items: row.items_summary,
			due: row.due,
			deliveryState: row.delivery_state ?? "not_booked",
			steps: STEP_NAMES.map((_, index) => ({
				status: rawSteps.find((s) => s.step_index === index)?.status ?? "todo",
			})),
		};
	});
}

type DashOpenCostRequest = {
	id: string;
	title: string;
	client: string;
	requestedById: string | null;
	requestedBy: string;
	requestedAt: string;
	waitingOnRequester: boolean;
	lastMessageBy: string | null;
	lastMessageAt: string | null;
};

/** Only open cost requests and their message headers (avoids loading images, parts and substitutes). */
async function getDashOpenCostRequests(requestedBy?: string): Promise<DashOpenCostRequest[]> {
	const supabase = await createClient();
	let query = supabase
		.from("cost_requests")
		.select(
			"id, title, client_name, requested_by, requested_by_name, requested_at, cost_request_messages(author_id, author_name, created_at)",
		)
		.eq("status", "open")
		.order("requested_at", { ascending: true });
	if (requestedBy) query = query.eq("requested_by", requestedBy);
	const { data, error } = await query;
	if (error) throw new Error(`Failed to load open cost requests: ${error.message}`);

	return (
		(data ?? []) as unknown as {
			id: string;
			title: string | null;
			client_name: string | null;
			requested_by: string | null;
			requested_by_name: string | null;
			requested_at: string;
			cost_request_messages:
				{ author_id: string | null; author_name: string; created_at: string }[] | null;
		}[]
	).map((row) => {
		const msgs = [...(row.cost_request_messages ?? [])].sort((a, b) =>
			a.created_at.localeCompare(b.created_at),
		);
		const last = msgs.at(-1);
		const waitingOnRequester = Boolean(last && last.author_id !== row.requested_by);
		return {
			id: row.id,
			title: row.title ?? "",
			client: row.client_name ?? "",
			requestedById: row.requested_by,
			requestedBy: row.requested_by_name ?? "Staff",
			requestedAt: row.requested_at,
			waitingOnRequester,
			lastMessageBy: last?.author_name ?? null,
			lastMessageAt: last?.created_at ?? null,
		};
	});
}

type DashMachineAlert = {
	id: string;
	name: string;
	condition: "working" | "out_of_service";
	nextService: string | null;
};

/** Active workshop machines that are out of service or overdue for scheduled maintenance. */
async function getDashAlertMachines(todayIso: string): Promise<DashMachineAlert[]> {
	const supabase = await createClient();
	const { data, error } = await supabase
		.from("machines")
		.select("id, name, condition, next_service")
		.eq("is_archived", false)
		.order("name", { ascending: true });
	if (error) throw new Error(`Failed to load machines: ${error.message}`);

	return (data ?? [])
		.map((row) => ({
			id: row.id as string,
			name: row.name as string,
			condition: row.condition as "working" | "out_of_service",
			nextService: (row.next_service as string | null) ?? null,
		}))
		.filter(
			(m) =>
				m.condition === "out_of_service" ||
				(m.nextService !== null && m.nextService < todayIso),
		)
		.sort((a, b) => {
			if (a.condition !== b.condition) return a.condition === "out_of_service" ? -1 : 1;
			return (a.nextService ?? "").localeCompare(b.nextService ?? "");
		});
}

function dashCurrentStep(card: DashActiveJobCard): number | null {
	const open = card.steps.findIndex((s) => ["active", "redo", "blocked"].includes(s.status));
	if (open >= 0) return open;
	const todo = card.steps.findIndex((s) => s.status === "todo");
	return todo >= 0 ? todo : null;
}

function dashStageOf(card: DashActiveJobCard): { label: string; tone: BadgeVariant } {
	if (card.deliveryState === "rejected") return { label: "Delivery rejected", tone: "danger" };
	const current = dashCurrentStep(card);
	if (current === null) return { label: "Ready", tone: "success" };
	const step = card.steps[current];
	if (step.status === "blocked") return { label: "Waiting on parts", tone: "warning" };
	if (step.status === "redo") return { label: `Redo: ${STEP_NAMES[current]}`, tone: "warning" };
	return { label: STEP_NAMES[current], tone: "info" };
}

function dashDueNote(due: string, today: dayjs.Dayjs): { text: string; urgent: boolean } {
	const days = dayjs(due).startOf("day").diff(today, "day");
	if (days < 0) return { text: `${-days} ${days === -1 ? "day" : "days"} overdue`, urgent: true };
	if (days === 0) return { text: "Due today", urgent: true };
	return { text: `${days} ${days === 1 ? "day" : "days"} left`, urgent: days <= 5 };
}

type RawFeedEvent = {
	id: string;
	at: string;
	actorId?: string | null;
	actorName?: string;
	buildText: (resolvedName: string) => string;
	href?: string;
};

const PAYMENT_KIND_LABEL: Record<string, string> = {
	deposit: "deposit",
	balance: "balance payment",
	part: "part payment",
};

const PO_ACTIVITY_VERB: Record<string, string> = {
	draft: "Drafted",
	approval: "Requested approval for",
	sent: "Sent",
	part: "Recorded part delivery on",
	received: "Received",
};

async function getFeed(user: { id: string; roleKey: AppRole }, view: View): Promise<FeedItem[]> {
	const supabase = await createClient();
	const mine = view === "sales" || view === "care";
	const canQuotes = canAccessRoute(user.roleKey, "/quotes");
	const canInvoices = canAccessRoute(user.roleKey, "/invoices");
	const canWorkOrders = canAccessRoute(user.roleKey, "/work-orders");
	const canPOs = canAccessRoute(user.roleKey, "/purchase-orders");
	const canCostRequests = canAccessRoute(user.roleKey, "/cost-requests");

	const includeQuotes = view === "all" || view === "acct" || view === "sales" || view === "care";
	const includePayments = view === "all" || view === "acct";
	const includeJobCards = view === "all" || view === "proc" || view === "prod";
	const includeOrders = view === "all" || view === "acct" || view === "proc" || view === "prod";
	const includeRequests =
		view === "all" || view === "proc" || view === "sales" || view === "care";

	const quoteQuery = includeQuotes
		? (() => {
				let q = supabase
					.from("quote_activity")
					.select(
						"id, actor_id, what, created_at, quotes!inner(quote_number, client_name, created_by)",
					)
					.order("created_at", { ascending: false })
					.limit(8);
				if (mine) q = q.eq("quotes.created_by", user.id);
				return q;
			})()
		: Promise.resolve({ data: null, error: null });

	const paymentQuery = includePayments
		? supabase
				.from("invoice_payments")
				.select(
					"id, invoice_number, kind, amount, recorded_by_name, created_at, invoices(bill_to_name)",
				)
				.order("created_at", { ascending: false })
				.limit(6)
		: Promise.resolve({ data: null, error: null });

	const jobCardQuery = includeJobCards
		? supabase
				.from("job_cards")
				.select("number, client_name, closed, created_by, created_at, updated_at")
				.order("updated_at", { ascending: false })
				.limit(6)
		: Promise.resolve({ data: null, error: null });

	const poQuery = includeOrders
		? supabase
				.from("purchase_orders")
				.select("number, status, raised_by, created_at, updated_at, suppliers(business)")
				.order("updated_at", { ascending: false })
				.limit(6)
		: Promise.resolve({ data: null, error: null });

	const requestQuery = includeRequests
		? (() => {
				let q = supabase
					.from("cost_requests")
					.select(
						"id, title, client_name, status, requested_by_name, approved_by_name, requested_at, resolved_at, updated_at",
					)
					.order("updated_at", { ascending: false })
					.limit(6);
				if (mine) q = q.eq("requested_by", user.id);
				return q;
			})()
		: Promise.resolve({ data: null, error: null });

	const [quoteRes, paymentRes, jobCardRes, poRes, requestRes] = await Promise.all([
		quoteQuery,
		paymentQuery,
		jobCardQuery,
		poQuery,
		requestQuery,
	]);

	const events: RawFeedEvent[] = [];

	for (const r of (quoteRes.data ?? []) as unknown as {
		id: number;
		actor_id: string | null;
		what: string;
		created_at: string;
		quotes:
			| { quote_number: string; client_name: string }
			| { quote_number: string; client_name: string }[]
			| null;
	}[]) {
		const quote = Array.isArray(r.quotes) ? r.quotes[0] : r.quotes;
		events.push({
			id: `qa-${r.id}`,
			at: r.created_at,
			actorId: r.actor_id,
			buildText: (name) => `${name}: ${r.what}${quote ? ` for ${quote.client_name}` : ""}`,
			href: canQuotes && quote ? `/quotes/${quote.quote_number}` : undefined,
		});
	}

	for (const p of (paymentRes.data ?? []) as unknown as {
		id: string;
		invoice_number: string;
		kind: string;
		amount: number | string;
		recorded_by_name: string | null;
		created_at: string;
		invoices: { bill_to_name: string } | { bill_to_name: string }[] | null;
	}[]) {
		const inv = Array.isArray(p.invoices) ? p.invoices[0] : p.invoices;
		const kindLabel = PAYMENT_KIND_LABEL[p.kind] ?? "payment";
		const amount = formatNaira(Number(p.amount));
		events.push({
			id: `pay-${p.id}`,
			at: p.created_at,
			actorName: p.recorded_by_name || "Staff",
			buildText: (name) =>
				`${name}: Recorded ${kindLabel} (${amount})${inv ? ` for ${inv.bill_to_name}` : ""}`,
			href: canInvoices ? `/invoices/${p.invoice_number}` : undefined,
		});
	}

	for (const jc of (jobCardRes.data ?? []) as unknown as {
		number: string;
		client_name: string;
		closed: boolean;
		created_by: string | null;
		created_at: string;
		updated_at: string;
	}[]) {
		const isNew = Math.abs(dayjs(jc.updated_at).diff(dayjs(jc.created_at), "second")) < 5;
		const verb = jc.closed ? "Completed" : isNew ? "Started" : "Updated";
		events.push({
			id: `jc-${jc.number}-${jc.updated_at}`,
			at: jc.updated_at,
			actorId: jc.created_by,
			buildText: (name) => `${name}: ${verb} ${jc.number} for ${jc.client_name}`,
			href: canWorkOrders ? `/work-orders/${jc.number}` : undefined,
		});
	}

	for (const po of (poRes.data ?? []) as unknown as {
		number: string;
		status: string;
		raised_by: string | null;
		updated_at: string;
		suppliers: { business: string } | { business: string }[] | null;
	}[]) {
		const supplier = Array.isArray(po.suppliers) ? po.suppliers[0] : po.suppliers;
		const verb = PO_ACTIVITY_VERB[po.status] ?? "Updated";
		events.push({
			id: `po-${po.number}-${po.updated_at}`,
			at: po.updated_at,
			actorName: po.raised_by || "Procurement",
			buildText: (name) =>
				`${name}: ${verb} ${po.number}${supplier?.business ? ` (${supplier.business})` : ""}`,
			href: canPOs ? `/purchase-orders?po=${encodeURIComponent(po.number)}` : undefined,
		});
	}

	for (const cr of (requestRes.data ?? []) as unknown as {
		id: string;
		title: string | null;
		client_name: string | null;
		status: "open" | "approved" | "declined";
		requested_by_name: string | null;
		approved_by_name: string | null;
		requested_at: string;
		resolved_at: string | null;
		updated_at: string;
	}[]) {
		const label = cr.client_name || cr.title || cr.id;
		const at = cr.resolved_at ?? cr.updated_at ?? cr.requested_at;
		const actorName =
			cr.status === "open"
				? cr.requested_by_name || "Staff"
				: cr.approved_by_name || "Procurement";
		const actionText =
			cr.status === "approved"
				? `Approved cost request ${cr.id} for ${label}`
				: cr.status === "declined"
					? `Declined cost request ${cr.id} for ${label}`
					: `Requested costing (${cr.id}) for ${label}`;
		events.push({
			id: `cr-${cr.id}-${at}`,
			at,
			actorName,
			buildText: (name) => `${name}: ${actionText}`,
			href: canCostRequests
				? `/cost-requests?request=${encodeURIComponent(cr.id)}`
				: undefined,
		});
	}

	const topEvents = events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);

	const actorIds = [
		...new Set(topEvents.map((e) => e.actorId).filter((id): id is string => Boolean(id))),
	];
	const nameOf = new Map<string, string>();
	if (actorIds.length > 0) {
		const { data: people } = await supabase.rpc("profile_display_names", { p_ids: actorIds });
		for (const p of (people ?? []) as { id: string; full_name: string }[]) {
			if (p.full_name) nameOf.set(p.id, p.full_name);
		}
	}

	return topEvents.map((e) => {
		const name = (e.actorId ? nameOf.get(e.actorId) : undefined) ?? e.actorName ?? "Staff";
		return {
			id: e.id,
			href: e.href,
			who: initialsOf(name),
			text: e.buildText(name),
			when: dayjs(e.at).format("D MMM, HH:mm"),
		};
	});
}

const initialsOf = (name: string) =>
	name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0]?.toUpperCase())
		.join("") || "?";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const isOpen = (q: DashQuote) => q.effectiveStatus === "sent" || q.effectiveStatus === "expiring";
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const listNames = (qs: DashQuote[]) =>
	qs
		.slice(0, 2)
		.map((q) => q.client)
		.join(", ") + (qs.length > 2 ? ` +${qs.length - 2}` : "");

function expiryLabel(validUntil: string, today: dayjs.Dayjs) {
	const days = dayjs(validUntil).startOf("day").diff(today, "day");
	return days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

function followUpItem(q: DashQuote, today: dayjs.Dayjs): AttentionItem {
	const when = expiryLabel(q.validUntil, today);
	const whatsapp = (q.phoneKey || q.phone).replace(/\D/g, "");
	const phone = q.phoneKey || (whatsapp ? `+${whatsapp}` : q.phone);
	return {
		id: `expiring-${q.number}`,
		tag: "Expiring",
		tone: "warning",
		title: `${q.client}: quote expires ${when}`,
		detail: `${q.items || q.number} · ${formatNaira(q.total)} · created by ${q.createdByName}`,
		cta: "Follow up",
		href: `/quotes/${q.number}`,
		followUp: {
			quoteNumber: q.number,
			client: q.client,
			email: q.email,
			whatsapp,
			phone,
			phoneLabel: q.phone || undefined,
			subject: `Your Majeurs quote ${q.number}`,
			message: `Hello ${q.client.split(" ")[0]}, a quick reminder that your quote ${q.number} expires ${when}. Let us know if you have any questions.`,
		},
	};
}

export async function getDashboard(user: { id: string; roleKey: AppRole }): Promise<DashboardData> {
	const view = VIEW_OF[user.roleKey];
	const now = dayjs();
	const today = now.startOf("day");
	const todayIso = today.format("YYYY-MM-DD");
	const nowIso = now.toISOString();
	const mine = view === "sales" || view === "care";

	const canOpenWorkOrders = canAccessRoute(user.roleKey, "/work-orders");
	const canOpenPOs = canAccessRoute(user.roleKey, "/purchase-orders");

	// Fetch only the domains this role's dashboard actually renders.
	const needsQuotes = view === "all" || view === "care" || view === "sales" || view === "acct";
	const needsInventory = view === "all" || view === "proc" || view === "prod";
	const needsOrders = view === "all" || view === "acct" || view === "proc" || view === "prod";
	const needsJobCards = view === "all" || view === "acct" || view === "proc" || view === "prod";
	const needsInvoices = view === "all" || view === "acct";
	const needsRequests = view === "all" || view === "proc" || view === "sales" || view === "care";
	const needsMachines = view === "all" || view === "prod";

	const emptyInventory: Inventory = { parts: [], demand: [] };
	const [quotes, inventory, orders, feed, activeCards, invoices, openRequests, alertMachines] =
		await Promise.all([
			needsQuotes
				? getDashQuotes(today, mine ? user.id : undefined)
				: Promise.resolve<DashQuote[]>([]),
			needsInventory ? getInventory() : Promise.resolve<Inventory>(emptyInventory),
			needsOrders ? getPurchaseOrders() : Promise.resolve<PurchaseOrder[]>([]),
			getFeed(user, view),
			needsJobCards ? getDashActiveJobCards() : Promise.resolve<DashActiveJobCard[]>([]),
			needsInvoices ? getInvoices() : Promise.resolve<Invoice[]>([]),
			needsRequests
				? getDashOpenCostRequests(mine ? user.id : undefined)
				: Promise.resolve<DashOpenCostRequest[]>([]),
			needsMachines
				? getDashAlertMachines(todayIso)
				: Promise.resolve<DashMachineAlert[]>([]),
		]);

	// Workshop (already filtered to open cards and ordered by due date in SQL)
	const waitingOnParts = activeCards.filter((c) => c.steps.some((st) => st.status === "blocked"));
	const dueThisWeek = activeCards.filter(
		(c) => dayjs(c.due).startOf("day").diff(today, "day") <= 7,
	);
	const readyCards = activeCards.filter(
		(c) => c.deliveryState !== "rejected" && dashCurrentStep(c) === null,
	);
	const production: ProductionRow[] = activeCards.slice(0, 8).map((c) => ({
		id: c.id,
		href: canOpenWorkOrders ? `/work-orders/${c.id}` : undefined,
		client: c.client,
		items: c.items,
		stage: dashStageOf(c),
		due: dashDueNote(c.due, today).text,
	}));

	// Money owed and recorded deposits (real invoice_payments when available)
	const partPaid = invoices.filter((inv) => invoiceStatusOf(inv) === "part");
	const depositByQuote = new Map<string, number>();
	for (const inv of invoices) {
		const depositSum = inv.payments
			.filter((p) => p.kind === "deposit")
			.reduce((acc, p) => acc + p.amount, 0);
		depositByQuote.set(inv.quoteNumber, depositSum);
	}

	// Quotes: sales and customer care already filtered to their own in SQL
	const scoped = quotes;
	const last30 = scoped.filter(
		(q) =>
			q.effectiveStatus !== "cancelled" &&
			dayjs(q.createdAt).isAfter(today.subtract(30, "day")),
	);
	const open = scoped.filter(isOpen);
	const drafts = scoped.filter((q) => q.effectiveStatus === "draft");
	const paid = scoped.filter((q) => q.effectiveStatus === "paid");
	const expiringSoon = open
		.filter((q) => q.effectiveStatus === "expiring")
		.sort((a, b) => a.validUntil.localeCompare(b.validUntil));
	const expectedDepositOf = (q: DashQuote) => q.total * q.depositRate;
	const recordedDepositsTotal = sum(
		paid.map((q) =>
			depositByQuote.has(q.number) ? depositByQuote.get(q.number)! : expectedDepositOf(q),
		),
	);

	// Stock and orders
	const lowStock = inventory.parts.filter((p) => stockFlag(p) !== null);
	const shortfalls = shortfallsOf(inventory);
	const awaitingApproval = orders.filter((po) => po.status === "approval");
	const incoming = orders
		.filter((po) => (po.status === "sent" || po.status === "part") && po.expected)
		.sort((a, b) => a.expected!.localeCompare(b.expected!));
	const receivedThisMonth = orders.filter(
		(po) => po.deliveredOn && dayjs(po.deliveredOn).isSame(today, "month"),
	);

	const expiringCard: OverviewItem = {
		label: "Expiring this week",
		value: String(expiringSoon.length),
		note: expiringSoon[0]
			? `${expiringSoon[0].client}, ${expiryLabel(expiringSoon[0].validUntil, today)}`
			: "Nothing expiring",
		...(expiringSoon.length > 0 && { tone: "warning" as const }),
	};
	const awaitingDepositCard: OverviewItem = {
		label: "Awaiting deposit",
		value: formatNaira(sum(open.map(expectedDepositOf))),
		note: open.length ? `From ${plural(open.length, "sent quote")}` : "No quotes sent",
	};

	const overview: Record<View, () => OverviewItem[]> = {
		all: () => [
			{
				label: "Quoted, last 30 days",
				value: formatNaira(sum(last30.map((q) => q.total))),
				note: plural(last30.length, "quote"),
			},
			{
				label: "Deposits recorded",
				value: formatNaira(recordedDepositsTotal),
				note: plural(paid.length, "order confirmed", "orders confirmed"),
			},
			awaitingDepositCard,
			expiringCard,
		],
		care: () => [
			{
				label: "My open quotes",
				value: String(open.length + drafts.length),
				note: `${formatNaira(sum([...open, ...drafts].map((q) => q.total)))} in total`,
			},
			{
				label: "Awaiting deposit",
				value: String(open.length),
				note: open.length ? listNames(open) : "None waiting",
			},
			{
				label: "Drafts",
				value: String(drafts.length),
				note: drafts.length ? listNames(drafts) : "No drafts",
			},
			expiringCard,
		],
		sales: () => overview.care(),
		acct: () => [
			{
				label: "Deposits recorded",
				value: formatNaira(recordedDepositsTotal),
				note: plural(paid.length, "deposit"),
			},
			awaitingDepositCard,
			{
				label: "Supplier deliveries this month",
				value: formatNaira(
					sum(
						receivedThisMonth.map((po) =>
							sum(po.lines.map((l) => l.received * l.unitCost)),
						),
					),
				),
				note: plural(receivedThisMonth.length, "order"),
			},
			{
				label: "Balances outstanding",
				value: formatNaira(sum(partPaid.map(balanceOf))),
				note: plural(partPaid.length, "invoice part paid", "invoices part paid"),
			},
		],
		proc: () => [
			{
				label: "Cost requests",
				value: String(openRequests.length),
				note: openRequests[0]
					? `Oldest: ${ageLabel(openRequests[0].requestedAt, nowIso)}`
					: "None waiting",
			},
			{
				label: "Short for orders",
				value: plural(new Set(shortfalls.map((s) => s.sku)).size, "part"),
				note: shortfalls[0] ? shortfalls[0].jobCard : "Nothing short",
				...(shortfalls.length > 0 && { tone: "danger" as const }),
			},
			{
				label: "Low stock",
				value: plural(lowStock.length, "part"),
				note: "Below reorder level or out",
				...(lowStock.length > 0 && { tone: "warning" as const }),
			},
			{
				label: "Deliveries expected",
				value: String(incoming.length),
				note: incoming[0]
					? `Next: ${dayjs(incoming[0].expected).format("D MMM")}`
					: "Nothing on order",
			},
		],
		prod: () => [
			{
				label: "Active job cards",
				value: String(activeCards.length),
				note: waitingOnParts.length
					? `${waitingOnParts.length} waiting on parts`
					: "None waiting on parts",
			},
			{
				label: "Due in 7 days",
				value: String(dueThisWeek.length),
				note: dueThisWeek[0]
					? `${dueThisWeek[0].client}, ${dayjs(dueThisWeek[0].due).format("D MMM")}`
					: "Nothing due",
				...(dueThisWeek.length > 0 && { tone: "warning" as const }),
			},
			{
				label: "Parts short",
				value: plural(new Set(shortfalls.map((s) => s.sku)).size, "part"),
				note: shortfalls.length ? "For confirmed job cards" : "Nothing short",
				...(shortfalls.length > 0 && { tone: "danger" as const }),
			},
			{
				label: "Ready for delivery",
				value: String(readyCards.length),
				note: readyCards[0] ? readyCards[0].client : "None ready",
			},
		],
	};

	// Things to act on, most urgent first
	const attention: AttentionItem[] = [];
	if (view === "all") {
		for (const po of awaitingApproval) {
			attention.push({
				id: `approve-${po.number}`,
				tag: "Approve",
				tone: "danger",
				title: `${po.number} needs your approval`,
				detail: `${po.supplierName} · ${formatNaira(poTotal(po))} · raised by ${po.raisedBy}`,
				cta: "Review order",
				href: `/purchase-orders?po=${encodeURIComponent(po.number)}`,
			});
		}
	}
	if (view !== "proc" && view !== "prod") {
		attention.push(...expiringSoon.slice(0, 5).map((q) => followUpItem(q, today)));
	}
	if (view === "care" || view === "sales") {
		for (const r of openRequests.filter((req) => req.waitingOnRequester).slice(0, 3)) {
			attention.push({
				id: `request-reply-${r.id}`,
				tag: "Reply needed",
				tone: "warning",
				title: `${r.id}: Procurement asked a question`,
				detail: `${r.client || r.title || "Custom design"} · ${r.lastMessageBy ?? "Procurement"} wrote ${ageLabel(r.lastMessageAt ?? r.requestedAt, nowIso)}`,
				cta: "Reply",
				href: `/cost-requests?request=${encodeURIComponent(r.id)}`,
			});
		}
		for (const q of drafts.slice(0, 3)) {
			attention.push({
				id: `draft-${q.number}`,
				tag: "Draft",
				tone: "neutral",
				title: `${q.client}: draft not sent yet`,
				detail: `${q.items || q.number} · ${formatNaira(q.total)}`,
				cta: "Open quote",
				href: `/quotes/${q.number}`,
			});
		}
	}
	if (view === "all" || view === "proc" || view === "prod") {
		if (shortfalls.length) {
			attention.push({
				id: "short",
				tag: "Short",
				tone: "danger",
				title: `${plural(new Set(shortfalls.map((s) => s.sku)).size, "part")} short for confirmed orders`,
				detail: [...new Set(shortfalls.map((s) => s.jobCard))].join(", "),
				cta: "View shortfall",
				href: "/inventory",
			});
		}
		if (lowStock.length && view !== "prod") {
			attention.push({
				id: "low",
				tag: "Low stock",
				tone: "warning",
				title: `${plural(lowStock.length, "part")} below reorder level or out`,
				detail: lowStock
					.slice(0, 3)
					.map((p) => p.name)
					.join(", "),
				cta: "Raise orders",
				href: "/inventory",
			});
		}
	}

	if (view === "all" || view === "proc") {
		for (const r of openRequests.slice(0, 3)) {
			attention.push({
				id: `request-${r.id}`,
				tag: r.waitingOnRequester ? "Waiting" : "Cost request",
				tone: "info",
				title: `${r.id}: ${r.client || r.title || "custom design"} needs costing`,
				detail: `Requested by ${r.requestedBy} · ${ageLabel(r.requestedAt, nowIso)}${r.waitingOnRequester ? " · Waiting on reply" : ""}`,
				cta: "Review",
				href: `/cost-requests?request=${encodeURIComponent(r.id)}`,
			});
		}
	}
	if (view === "all" || view === "prod") {
		const urgentCards = activeCards.filter((c) => {
			if (c.deliveryState === "rejected") return true;
			if (c.steps.some((s) => s.status === "blocked" || s.status === "redo")) return true;
			return dashDueNote(c.due, today).urgent;
		});
		for (const c of urgentCards.slice(0, 4)) {
			const stage = dashStageOf(c);
			const dueInfo = dashDueNote(c.due, today);
			const isOverdue = dayjs(c.due).startOf("day").isBefore(today);
			const tag =
				c.deliveryState === "rejected"
					? "Rejected"
					: stage.label === "Waiting on parts"
						? "Blocked"
						: stage.label.startsWith("Redo:")
							? "Redo"
							: "Due";
			const tone: BadgeVariant =
				c.deliveryState === "rejected" || isOverdue ? "danger" : "warning";
			attention.push({
				id: `due-${c.id}`,
				tag,
				tone,
				title: `${c.id} (${c.client}): ${dueInfo.text.toLowerCase()}`,
				detail: `${c.items} · ${stage.label}`,
				cta: "Open job card",
				href: `/work-orders/${c.id}`,
			});
		}
		for (const m of alertMachines.slice(0, 3)) {
			const outOfService = m.condition === "out_of_service";
			attention.push({
				id: `machine-${m.id}`,
				tag: outOfService ? "Machine" : "Service",
				tone: outOfService ? "danger" : "warning",
				title: `${m.name}: ${outOfService ? "out of service" : "service overdue"}`,
				detail: outOfService
					? "Needs repair before workshop use"
					: `Service was due ${dayjs(m.nextService).format("D MMM YYYY")}`,
				cta: "Open machine",
				href: `/machines/${m.id}`,
			});
		}
	}
	if (view === "acct" || view === "all") {
		for (const inv of partPaid.slice(0, 3)) {
			attention.push({
				id: `balance-${inv.id}`,
				tag: "Balance",
				tone: "info",
				title: `${inv.client}: ${formatNaira(balanceOf(inv))} balance due`,
				detail: inv.id,
				cta: "Open invoice",
				href: `/invoices/${inv.id}`,
			});
		}
	}

	const pipeline: PipelineRow[] = (["draft", "sent", "expiring", "paid", "expired"] as const)
		.map((status) => ({
			label: QUOTE_STATUS[status].label,
			tone: QUOTE_STATUS[status].tone,
			amount: sum(last30.filter((q) => q.effectiveStatus === status).map((q) => q.total)),
		}))
		.filter((r) => r.amount > 0);

	const deliveries: DeliveryItem[] = incoming.slice(0, 5).map((po) => ({
		id: po.number,
		href: canOpenPOs ? `/purchase-orders?po=${encodeURIComponent(po.number)}` : undefined,
		date: dayjs(po.expected).format("D MMM"),
		tone: dayjs(po.expected).startOf("day").isBefore(today) ? "danger" : "info",
		client: po.supplierName,
		detail: `${po.number} · ${po.lines.map((l) => l.name).join(", ")}`,
	}));

	return {
		dateLabel: today.format("dddd, D MMMM YYYY"),
		scope: SCOPE[view],
		overview: overview[view](),
		attention,
		production: view === "care" || view === "sales" ? undefined : production,
		canOpenWorkOrders,
		deliveries: view === "prod" || view === "proc" ? deliveries : undefined,
		pipeline: view === "prod" || view === "proc" ? undefined : pipeline,
		feed,
	};
}
