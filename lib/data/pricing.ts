import dayjs from "dayjs";
import { cacheLife, cacheTag } from "next/cache";
import { CACHE_TAGS } from "@/lib/cacheTags";
import { DISCOUNT_WHO, parseTradeTiers } from "@/lib/companySettings";
import { getPricingRulesRow } from "@/lib/data/companySettings";
import type { MarkupCategory, PricingChange, PricingRule } from "@/lib/pricing";
import { DEPOSIT_RATE, MAX_GENERAL_DISCOUNT, USD_RATE, VALID_DAYS } from "@/lib/quoteBuilder";
import { VAT_RATE } from "@/lib/quotes";
import { hasPermission } from "@/lib/roles";
import { getCurrentUser } from "@/lib/session";
import { createAdminClient, hasAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

async function readCachedMarkupCategories(): Promise<MarkupCategory[]> {
	"use cache";
	cacheLife("hours");
	cacheTag(CACHE_TAGS.markupCategories);

	const supabase = createAdminClient();
	const { data, error } = await supabase
		.from("markup_categories")
		.select("id, name, furniture_types_count, markup_percent, ceiling_percent, example_cost")
		.order("sort_order", { ascending: true })
		.order("name", { ascending: true });

	if (error) {
		throw new Error(`Failed to load markup categories: ${error.message}`);
	}

	return (data ?? []).map((row) => ({
		id: row.id,
		name: row.name,
		types: Number(row.furniture_types_count),
		markup: Number(row.markup_percent),
		ceiling: Number(row.ceiling_percent),
		exampleCost: Number(row.example_cost),
	}));
}

export async function getMarkupCategories(): Promise<MarkupCategory[]> {
	const user = await getCurrentUser();
	if (
		!hasPermission(user.roleKey, "pricing_rules.edit") &&
		!hasPermission(user.roleKey, "quotes.view_prices")
	) {
		return [];
	}

	if (hasAdminClient()) {
		return readCachedMarkupCategories();
	}

	const supabase = await createClient();
	const { data, error } = await supabase
		.from("markup_categories")
		.select("id, name, furniture_types_count, markup_percent, ceiling_percent, example_cost")
		.order("sort_order", { ascending: true })
		.order("name", { ascending: true });

	if (error) {
		throw new Error(`Failed to load markup categories: ${error.message}`);
	}

	return (data ?? []).map((row) => ({
		id: row.id,
		name: row.name,
		types: Number(row.furniture_types_count),
		markup: Number(row.markup_percent),
		ceiling: Number(row.ceiling_percent),
		exampleCost: Number(row.example_cost),
	}));
}

export async function getPricingRules(): Promise<PricingRule[]> {
	const data = await getPricingRulesRow();

	const vatRate = Number(data.vat_rate ?? VAT_RATE);
	const depositRate = Number(data.deposit_rate ?? DEPOSIT_RATE);
	const validDays = Number(data.quote_validity_days ?? VALID_DAYS);
	const maxDiscount = Number(data.max_general_discount_percent ?? MAX_GENERAL_DISCOUNT);
	const usdRate = Number(data.usd_exchange_rate ?? USD_RATE);

	const tiers = parseTradeTiers(data.trade_tiers);
	const tradeTiersValue =
		tiers.length > 0
			? `${tiers.map((t) => t.discountPercent).join(" / ")}%`
			: (data.trade_tiers_label ?? "5 / 10 / 20%");

	const discountWhoLabel =
		DISCOUNT_WHO.find((w) => w.value === data.general_discount_who)?.label ??
		"Customer care and sales";

	const usdSetAt = data.usd_rate_set_at ? dayjs(data.usd_rate_set_at) : null;
	const usdWho =
		data.usd_rate_set_by_label && usdSetAt?.isValid()
			? `Updated by ${data.usd_rate_set_by_label} · ${usdSetAt.format("D MMM")}`
			: "Accounting, MD and GM";

	return [
		{ label: "VAT", who: "MD and GM only", value: `${Number((vatRate * 100).toFixed(2))}%` },
		{
			label: "Deposit to confirm",
			who: "MD and GM only",
			value: `${Number((depositRate * 100).toFixed(2))}%`,
		},
		{ label: "Quote validity", who: "MD and GM only", value: `${validDays} days` },
		{
			label: "General discount",
			who: `${discountWhoLabel}; not for trade clients`,
			value: `Up to ${maxDiscount}%`,
		},
		{
			label: "Trade tiers",
			who: "Pre-VAT spend in the last 365 days",
			value: tradeTiersValue,
		},
		{
			label: "USD rate",
			who: usdWho,
			value: `₦${usdRate.toLocaleString("en-NG")} / $`,
		},
	];
}

export async function getPricingHistory(): Promise<PricingChange[]> {
	const supabase = await createClient();
	const { data, error } = await supabase
		.from("pricing_history")
		.select("summary, actor_label, created_at")
		.order("created_at", { ascending: false })
		.limit(20);

	if (error) {
		throw new Error(`Failed to load pricing history: ${error.message}`);
	}

	return (data ?? []).map((row) => ({
		what: row.summary,
		who: `${row.actor_label} · ${dayjs(row.created_at).format("D MMM YYYY, HH:mm")}`,
	}));
}
