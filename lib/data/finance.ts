import { lagosToday } from "@/lib/lagosTime";
import { getCompanyConfig } from "@/lib/data/companySettings";
import { getInvoices } from "@/lib/data/invoices";
import {
	CATEGORY_LABELS,
	PAYMENT_METHODS,
	type FinanceCategory,
	type FinanceEntry,
} from "@/lib/finance";
import { balanceOf } from "@/lib/invoices";
import { createClient } from "@/utils/supabase/server";

export type OwedToday = {
	toMajeurs: { amount: number; invoices: number };
	toSuppliers: { amount: number; purchaseOrders: number };
};

export type FinanceData = {
	/** YYYY-MM-DD, so the server and the browser agree on what "today" is. */
	today: string;
	/** Company VAT rate from Settings → Tax, as a fraction (e.g. 0.075 for 7.5%). */
	vatRate: number;
	/** Every entry, newest first. */
	entries: FinanceEntry[];
	owed: OwedToday;
};

type PaymentMethod = (typeof PAYMENT_METHODS)[number]["value"];

type ExpenseRow = {
	id: string;
	paid_on: string;
	category: FinanceCategory;
	amount: number | string;
	paid_to: string;
	method: PaymentMethod;
	reference: string;
	note: string;
	recorded_by_name: string;
};

type OrderRow = {
	number: string;
	order_date: string;
	delivered_on: string | null;
	status: string;
	raised_by: string;
	suppliers: { business: string } | null;
	purchase_order_lines: {
		ordered: number | string;
		received: number | string;
		unit_cost: number | string;
	}[];
	/** Each delivery's parts: one finance entry per delivery, on its own date. */
	purchase_order_receipts: {
		delivery_id: string;
		delivered_on: string;
		qty: number | string;
		unit_cost: number | string;
	}[];
};

type MaintenanceRow = {
	id: string;
	machine_id: string;
	done_on: string;
	type: string;
	done_by: string;
	logged_by: string;
	notes: string;
	cost: number | string;
	machines: { name: string } | null;
};

const PAYMENT_TEXT = {
	deposit: "Deposit from",
	balance: "Balance payment from",
	part: "Part payment from",
} as const;

/**
 * The ledger behind Revenue & expenses, built from real money movements:
 * - money in: every payment recorded on an invoice (deposits, balances, part payments);
 * - money out: expenses recorded by hand, materials received on purchase orders
 *   (one entry per delivery: quantity received × unit cost, on that delivery's date),
 *   and paid machine maintenance logs.
 */
export async function getFinanceData(): Promise<FinanceData> {
	const supabase = await createClient();
	const [settings, invoices, expensesResult, ordersResult, maintenanceResult] = await Promise.all(
		[
			getCompanyConfig(),
			getInvoices(),
			supabase
				.from("expenses")
				.select(
					"id, paid_on, category, amount, paid_to, method, reference, note, recorded_by_name",
				)
				.order("paid_on", { ascending: false }),
			supabase
				.from("purchase_orders")
				.select(
					"number, order_date, delivered_on, status, raised_by, suppliers(business), purchase_order_lines(ordered, received, unit_cost), purchase_order_receipts(delivery_id, delivered_on, qty, unit_cost)",
				)
				.in("status", ["approval", "sent", "part", "received"]),
			supabase
				.from("machine_maintenance")
				.select(
					"id, machine_id, done_on, type, done_by, logged_by, notes, cost, machines(name)",
				)
				.gt("cost", 0)
				.order("done_on", { ascending: false }),
		],
	);
	if (expensesResult.error) {
		throw new Error(`Failed to load expenses: ${expensesResult.error.message}`);
	}
	if (ordersResult.error) {
		throw new Error(`Failed to load purchase orders: ${ordersResult.error.message}`);
	}
	if (maintenanceResult.error) {
		throw new Error(`Failed to load machine maintenance: ${maintenanceResult.error.message}`);
	}
	const expenses = (expensesResult.data ?? []) as ExpenseRow[];
	const orders = (ordersResult.data ?? []) as unknown as OrderRow[];
	const maintenance = (maintenanceResult.data ?? []) as unknown as MaintenanceRow[];

	const income: FinanceEntry[] = invoices.flatMap((invoice) =>
		invoice.payments.map((p) => ({
			id: `pay-${p.id}`,
			date: p.date,
			kind: "in" as const,
			category: p.kind === "deposit" ? ("dep" as const) : ("bal" as const),
			amount: p.amount,
			description: `${PAYMENT_TEXT[p.kind]} ${invoice.client}`,
			reference: p.reference ? `${invoice.id} · ref ${p.reference}` : invoice.id,
			recordedBy: p.recordedBy,
			href: `/invoices/${invoice.id}`,
			linkKind: "invoice" as const,
			vatRate: invoice.vatRate,
		})),
	);

	const running: FinanceEntry[] = expenses.map((e) => ({
		id: `exp-${e.id}`,
		expenseId: e.id,
		date: e.paid_on,
		kind: "out",
		category: e.category,
		amount: Number(e.amount),
		description: `${CATEGORY_LABELS[e.category]}: ${e.paid_to}`,
		paidTo: e.paid_to,
		method: e.method,
		reference: e.reference,
		note: e.note || undefined,
		recordedBy: e.recorded_by_name || "Staff",
	}));

	const sum = (lines: OrderRow["purchase_order_lines"], qty: "received" | "outstanding") =>
		lines.reduce((total, l) => {
			const received = Number(l.received);
			const count = qty === "received" ? received : Math.max(0, Number(l.ordered) - received);
			return total + count * Number(l.unit_cost);
		}, 0);

	// One entry per delivery, so part deliveries land in the month they arrived
	const materials: FinanceEntry[] = orders.flatMap((po) => {
		const deliveries = new Map<string, { date: string; amount: number }>();
		for (const r of po.purchase_order_receipts ?? []) {
			const delivery = deliveries.get(r.delivery_id) ?? { date: r.delivered_on, amount: 0 };
			delivery.amount += Number(r.qty) * Number(r.unit_cost);
			deliveries.set(r.delivery_id, delivery);
		}
		const several = deliveries.size > 1;
		return [...deliveries.entries()]
			.filter(([, d]) => d.amount > 0)
			.sort(([, a], [, b]) => a.date.localeCompare(b.date))
			.map(([deliveryId, d], i) => ({
				id: `po-${po.number}-${deliveryId}`,
				date: d.date,
				kind: "out" as const,
				category: "mat" as const,
				amount: d.amount,
				description: `Materials from ${po.suppliers?.business ?? "supplier"}${several ? ` (delivery ${i + 1})` : ""}`,
				reference: po.number,
				recordedBy: po.raised_by,
				href: `/purchase-orders?search=${encodeURIComponent(po.number)}`,
				linkKind: "purchase_order" as const,
			}));
	});

	const machineCosts: FinanceEntry[] = maintenance.map((m) => ({
		id: `mnt-${m.id}`,
		date: m.done_on,
		kind: "out" as const,
		category: "mnt" as const,
		amount: Number(m.cost),
		description: `${m.type}: ${m.machines?.name ?? m.machine_id}`,
		reference: m.done_by,
		note: m.notes || undefined,
		recordedBy: m.logged_by || "Staff",
		href: `/machines/${m.machine_id}`,
		linkKind: "machine" as const,
	}));

	const partPaid = invoices.filter((i) => balanceOf(i) > 0);
	const openOrders = orders.filter((po) => po.status !== "received");

	return {
		today: lagosToday(),
		vatRate: settings.tax.vatPercent / 100,
		entries: [...income, ...running, ...materials, ...machineCosts].sort((a, b) =>
			b.date.localeCompare(a.date),
		),
		owed: {
			toMajeurs: {
				amount: partPaid.reduce((total, i) => total + balanceOf(i), 0),
				invoices: partPaid.length,
			},
			toSuppliers: {
				amount: openOrders.reduce(
					(total, po) => total + sum(po.purchase_order_lines ?? [], "outstanding"),
					0,
				),
				purchaseOrders: openOrders.length,
			},
		},
	};
}
