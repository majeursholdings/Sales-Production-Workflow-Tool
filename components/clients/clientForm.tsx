"use client";

import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { Callout } from "@/components/common/card";
import MainForm from "@/components/forms";
import { normalizeNigerianPhone, validators } from "@/components/forms/form.validators";
import {
	addressFieldConfigs,
	addressFromValues,
	addressRowPairs,
	addressValues,
	useAddressCountry,
} from "@/components/forms/addressFields";
import { nameFieldConfigs, nameRow } from "@/components/forms/nameFields";
import type { FormFieldConfig } from "@/components/forms/types";
import { addressLine, isBlankAddress } from "@/lib/address";
import { CLIENT_SOURCES, type Client } from "@/lib/clients";
import type { TradeTier } from "@/lib/companySettings";
import { formatNaira } from "@/lib/currency";
import { joinName, splitName } from "@/lib/names";

const ADDRESS = "address";

type Values = Record<`${typeof ADDRESS}:${string}`, string> & {
	title: string;
	firstName: string;
	surname: string;
	phone: string;
	email: string;
	birthday: string;
	preferredContact: string;
	source: string;
	sourceDetail: string;
	trade: boolean;
	company: string;
	notes: string;
};

const SOCIAL_PLATFORM_NAMES = [
	"Instagram",
	"TikTok",
	"Facebook",
	"X (Twitter)",
	"Pinterest",
	"LinkedIn",
] as const;

const SOCIAL_PLATFORMS = SOCIAL_PLATFORM_NAMES.map((p) => ({
	label: p,
	value: p,
}));

const SOURCE_VALUES = new Set(CLIENT_SOURCES.map((s) => s.value));

/** The one extra question each "how did they come to Majeurs?" answer asks. */
function sourceDetailField(source: string): FormFieldConfig | null {
	switch (source) {
		case "Referral":
			return {
				name: "sourceDetail",
				type: "text",
				label: "Referred by",
				placeholder: "Search clients or type a name",
			};
		case "Social media":
			return {
				name: "sourceDetail",
				type: "select",
				label: "Which platform?",
				options: SOCIAL_PLATFORMS,
			};
		case "Local outreach":
			return {
				name: "sourceDetail",
				type: "text",
				label: "Event or campaign",
				placeholder: "e.g. Lagos Design Week 2026",
			};
		case "Other":
			return {
				name: "sourceDetail",
				type: "text",
				label: "Tell us more",
				placeholder: "Where did they hear about us?",
			};
		default:
			return null;
	}
}

/** The existing client this phone or email already belongs to, if any. */
function findDuplicate(
	clients: Client[],
	phone: string | undefined,
	email: string | undefined,
	ignoreId?: string,
) {
	const phoneKey = phone ? normalizeNigerianPhone(phone) : null;
	const mail = email?.trim().toLowerCase();
	return clients.find(
		(c) =>
			c.id !== ignoreId &&
			((phoneKey && c.phoneKey === phoneKey) || (mail && c.email.toLowerCase() === mail)),
	);
}

function initialSource(client?: Client): { source: string; sourceDetail: string } {
	if (!client) return { source: "Referral", sourceDetail: "" };
	const raw = client.source?.trim() ?? "";
	if ((SOCIAL_PLATFORM_NAMES as readonly string[]).includes(raw)) {
		return { source: "Social media", sourceDetail: raw };
	}
	if (SOURCE_VALUES.has(raw)) {
		return { source: raw, sourceDetail: client.sourceDetail ?? "" };
	}
	if (raw) {
		return { source: "Other", sourceDetail: client.sourceDetail || raw };
	}
	return { source: "Referral", sourceDetail: client.sourceDetail ?? "" };
}

function formatTradeTierSummary(tiers?: TradeTier[]): string {
	if (!tiers?.length) {
		return "Starts at no discount. Spending is counted from today: 5% after ₦20M, 10% after ₦50M and 20% after ₦100M paid in the last 365 days.";
	}
	const sorted = [...tiers].sort((a, b) => a.minSpend - b.minSpend);
	const parts = sorted.map(
		(t) => `${t.discountPercent}% after ${formatNaira(t.minSpend).replace(".00", "")}`,
	);
	const list =
		parts.length <= 1
			? parts[0]
			: `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
	return `Starts at no discount. Spending is counted from today: ${list} paid in the last 365 days.`;
}

/**
 * The client form: every detail we keep, a duplicate check by phone and
 * email as you type, and the trade program option. Used by the add/edit
 * client drawer and the quote's client step.
 */
export default function ClientForm({
	clients,
	initial,
	tradeTiers,
	onSubmit,
	submitLabel,
	onCancel,
}: {
	clients: Client[];
	/** When set, pre-fills the form to edit an existing client. */
	initial?: Client;
	/** Configured Trade program tiers from Settings → Trade program. */
	tradeTiers?: TradeTier[];
	onSubmit: (client: Client) => void | Promise<void>;
	submitLabel?: string;
	onCancel?: () => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	const isEdit = Boolean(initial);
	const fallbackNames = initial ? splitName(initial.name) : { firstName: "", surname: "" };
	const initSource = initialSource(initial);
	const initPhone =
		initial?.phone ??
		(() => {
			const first = initial?.contact.split(" · ")[0] ?? "";
			return first === initial?.email ? "" : first;
		})();

	const methods = useForm<Values>({
		mode: "onTouched",
		defaultValues: {
			title: initial?.title ?? "",
			firstName: initial?.firstName || fallbackNames.firstName,
			surname: initial?.surname || fallbackNames.surname,
			phone: initPhone,
			email: initial?.email ?? "",
			birthday: initial?.birthday ?? "",
			preferredContact: initial?.preferredContact || "WhatsApp",
			source: initSource.source,
			sourceDetail: initSource.sourceDetail,
			trade: initial?.type === "Trade",
			company: initial?.company ?? "",
			notes: initial?.notes ?? "",
			...addressValues(ADDRESS, initial?.addressParts, initial?.location),
		},
	});
	const [source, trade] = useWatch({ control: methods.control, name: ["source", "trade"] });
	const country = useAddressCountry(methods.control, ADDRESS);

	const fields = useMemo<FormFieldConfig[]>(() => {
		const detail = sourceDetailField(source);
		return [
			...nameFieldConfigs({ description: "As it should appear on quotes." }),
			{
				name: "phone",
				type: "tel",
				label: "Phone",
				placeholder: "0801 234 5678",
				autoComplete: "tel",
				validation: validators.phone(),
			},
			{
				name: "email",
				type: "email",
				label: "Email (optional)",
				placeholder: "name@example.com",
				autoComplete: "email",
				validation: {
					pattern: {
						value: /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,8}$/i,
						message: "Please enter a valid email address",
					},
				},
			},
			...addressFieldConfigs({
				prefix: ADDRESS,
				country,
				form: methods,
				title: "Delivery address",
				optional: true,
				description: "House number and street. Leave blank if you don't have it yet.",
			}),
			{
				name: "birthday",
				type: "day-month",
				label: "Birthday (optional)",
				placeholder: "Day and month",
				description: "For birthday reminders. No year needed.",
			},
			{
				name: "preferredContact",
				type: "select",
				label: "Preferred contact",
				options: ["WhatsApp", "Phone call", "Email"].map((v) => ({ label: v, value: v })),
			},
			{
				name: "source",
				type: "radio",
				label: "How did they come to Majeurs?",
				options: CLIENT_SOURCES,
			},
			...(detail ? [detail] : []),
			{
				name: "trade",
				type: "checkbox",
				label: "Join the trade program (interior designers, architects and businesses buying for their clients)",
				defaultValue: false,
			},
			...(trade
				? [
						{
							name: "company",
							type: "text" as const,
							label: "Company name",
							placeholder: "Registered or trading name",
							description: "Shown on quotes and invoices.",
							validation: validators.required("Company name"),
						},
					]
				: []),
			{
				name: "notes",
				type: "textarea",
				label: "Notes (optional)",
				placeholder: "Preferences, access, measurements…",
				rows: 3,
			},
		];
	}, [source, trade, country, methods]);

	const submit = async (v: Values) => {
		const address = addressFromValues(ADDRESS, v);
		const addressParts = isBlankAddress(address) ? null : address;
		const phone = v.phone.trim();
		const email = v.email?.trim() ?? "";
		const phoneKey = normalizeNigerianPhone(phone);
		const detail = sourceDetailField(v.source) ? (v.sourceDetail?.trim() ?? "") : "";

		setSubmitting(true);
		try {
			await onSubmit({
				id: initial?.id ?? crypto.randomUUID(),
				name: joinName(v),
				title: v.title ?? "",
				firstName: v.firstName.trim(),
				surname: v.surname.trim(),
				phone,
				contact: [phone, email].filter(Boolean).join(" · "),
				phoneKey,
				email,
				type: v.trade ? "Trade" : "Individual",
				company: v.trade ? v.company.trim() : "",
				location: addressParts ? addressLine(addressParts) : "",
				addressParts,
				birthday: v.birthday?.trim() ?? "",
				preferredContact: v.preferredContact || "WhatsApp",
				source: v.source,
				sourceDetail: detail,
				notes: v.notes?.trim() ?? "",
				quotes: initial?.quotes ?? 0,
				spent: initial?.spent ?? 0,
				last: initial?.last ?? "No quotes yet",
				tier: v.trade ? (initial?.tier || "Starter · no discount yet") : "",
			});
		} finally {
			setSubmitting(false);
		}
	};

	const buttonLabel = submitLabel ?? (isEdit ? "Save changes" : "Add client");

	return (
		<MainForm<Values>
			methods={methods}
			fields={fields}
			isLoading={submitting}
			rowPairs={[
				nameRow(),
				["phone", "email"],
				...addressRowPairs(ADDRESS, country),
				["birthday", "preferredContact"],
			]}
			onSubmit={submit}
			hideRequiredMarks
			footerSlot={(values) => {
				const duplicate = findDuplicate(clients, values.phone, values.email, initial?.id);
				return (
					<>
						{duplicate && (
							<Callout
								role="alert"
								className="border border-warning-line bg-warning-subtle"
							>
								<span>
									<strong>
										That{" "}
										{duplicate.phoneKey &&
										duplicate.phoneKey ===
											normalizeNigerianPhone(values.phone ?? "")
											? "phone"
											: "email"}{" "}
										belongs to {duplicate.name}.
									</strong>{" "}
									Same person? Check their record instead, or carry on if
									it&apos;s shared.
								</span>
							</Callout>
						)}
						{values.trade && (
							<Callout>
								<span className="text-small text-fg-secondary">
									{formatTradeTierSummary(tradeTiers)}
								</span>
							</Callout>
						)}
					</>
				);
			}}
			renderFooter={({ isLoading, canSubmit }) => (
				<div className="flex flex-wrap items-center justify-end gap-3">
					{onCancel && (
						<Button onClick={onCancel} disabled={isLoading}>
							Cancel
						</Button>
					)}
					<Button type="submit" variant="primary" disabled={isLoading || !canSubmit}>
						{isLoading ? "Saving…" : buttonLabel}
					</Button>
				</div>
			)}
		/>
	);
}
