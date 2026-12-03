"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { controlClass } from "@/components/forms/input";
import { cn } from "@/lib/cn";
import { SOFA_HOURS, type OverheadInputs } from "@/lib/costRates";
import { wholeNaira } from "@/lib/quoteBuilder";
import { saveOverheadsAction } from "@/app/(dashboard)/cost-rates/actions";

type FormValues = {
	rent: string;
	power: string;
	other: string;
	hoursEach: string;
};

const parseAmount = (v: string) => {
	const cleaned = String(v ?? "")
		.replace(/,/g, "")
		.trim();
	if (!cleaned) return 0;
	const num = Number(cleaned);
	return Number.isFinite(num) ? num : NaN;
};

const formatMoney = (n: number) => n.toLocaleString("en-NG");

function validateNonNegativeMoney(label: string) {
	return (v: string) => {
		const n = parseAmount(v);
		if (Number.isNaN(n) || n < 0) return `${label} must be ₦0 or more`;
		if (n > 1_000_000_000_000) return `${label} amount looks too high`;
		return true;
	};
}

/** Workshop overhead: the monthly costs and workshop hours, and the hourly rate they work out to. */
export default function OverheadEditor({ initial }: { initial: OverheadInputs }) {
	const [saving, setSaving] = useState(false);

	const formValues = useMemo<FormValues>(
		() => ({
			rent: formatMoney(initial.rent),
			power: formatMoney(initial.power),
			other: formatMoney(initial.other),
			hoursEach: String(initial.hoursEach),
		}),
		[initial.rent, initial.power, initial.other, initial.hoursEach],
	);

	const {
		register,
		handleSubmit,
		control,
		reset,
		formState: { errors },
	} = useForm<FormValues>({
		mode: "onTouched",
		values: formValues,
	});

	const watched = useWatch({ control });
	const rentN = Math.max(0, parseAmount(watched.rent ?? "") || 0);
	const powerN = Math.max(0, parseAmount(watched.power ?? "") || 0);
	const otherN = Math.max(0, parseAmount(watched.other ?? "") || 0);
	const hoursN = Math.max(0, parseAmount(watched.hoursEach ?? "") || 0);

	const monthly = rentN + powerN + otherN + initial.staffMonthly;
	const workshopHours = initial.productionCount * hoursN;
	const rate = workshopHours > 0 ? monthly / workshopHours : 0;

	const rows: [string, string][] = [
		["Rent", wholeNaira(rentN)],
		["Power and diesel", wholeNaira(powerN)],
		["Internet, security and cleaning", wholeNaira(otherN)],
		["Non-production team", wholeNaira(initial.staffMonthly)],
	];

	const onSubmit = async (values: FormValues) => {
		if (saving) return;
		const nextRent = parseAmount(values.rent);
		const nextPower = parseAmount(values.power);
		const nextOther = parseAmount(values.other);
		const nextHours = parseAmount(values.hoursEach);

		setSaving(true);
		const result = await saveOverheadsAction({
			rent: nextRent,
			power: nextPower,
			other: nextOther,
			hoursEach: nextHours,
		});
		setSaving(false);

		if (!result.ok) {
			toast.error(result.message);
			return;
		}

		reset({
			rent: formatMoney(nextRent),
			power: formatMoney(nextPower),
			other: formatMoney(nextOther),
			hoursEach: String(nextHours),
		});
		toast.success(
			"Saved. New quotes use these rates from now on; quotes already sent keep theirs.",
		);
	};

	return (
		<form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-6" noValidate>
			<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
				<Card className="gap-5">
					<h2>Monthly costs that aren&apos;t tied to one piece</h2>
					<div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
						<label className="flex min-w-0 flex-col gap-2">
							<span className="text-body font-bold">
								Rent (showroom and workshop)
							</span>
							<input
								inputMode="decimal"
								aria-invalid={!!errors.rent || undefined}
								className={cn(
									controlClass,
									"h-10 tabular",
									errors.rent && "border-danger-fg",
								)}
								{...register("rent", {
									validate: validateNonNegativeMoney("Rent"),
								})}
							/>
							<small
								className={cn(
									"text-small",
									errors.rent ? "text-danger-fg" : "text-fg-tertiary",
								)}
							>
								{errors.rent?.message ?? "Per month (₦)"}
							</small>
						</label>

						<label className="flex min-w-0 flex-col gap-2">
							<span className="text-body font-bold">Power and diesel</span>
							<input
								inputMode="decimal"
								aria-invalid={!!errors.power || undefined}
								className={cn(
									controlClass,
									"h-10 tabular",
									errors.power && "border-danger-fg",
								)}
								{...register("power", {
									validate: validateNonNegativeMoney("Power and diesel"),
								})}
							/>
							<small
								className={cn(
									"text-small",
									errors.power ? "text-danger-fg" : "text-fg-tertiary",
								)}
							>
								{errors.power?.message ?? "Per month, average of the last 3 months"}
							</small>
						</label>

						<label className="flex min-w-0 flex-col gap-2">
							<span className="text-body font-bold">
								Internet, security and cleaning
							</span>
							<input
								inputMode="decimal"
								aria-invalid={!!errors.other || undefined}
								className={cn(
									controlClass,
									"h-10 tabular",
									errors.other && "border-danger-fg",
								)}
								{...register("other", {
									validate: validateNonNegativeMoney("Other monthly costs"),
								})}
							/>
							<small
								className={cn(
									"text-small",
									errors.other ? "text-danger-fg" : "text-fg-tertiary",
								)}
							>
								{errors.other?.message ?? "Per month (₦)"}
							</small>
						</label>

						<label className="flex min-w-0 flex-col gap-2">
							<span className="text-body font-bold">Non-production team</span>
							<input
								value={wholeNaira(initial.staffMonthly)}
								disabled
								readOnly
								className={cn(controlClass, "h-10 tabular")}
							/>
							<small className="text-small text-fg-tertiary">
								From <Link href="/staff">Staff</Link>: {initial.staffCount}{" "}
								{initial.staffCount === 1 ? "person" : "people"}
							</small>
						</label>
					</div>
					<div className="h-px bg-line" />
					<h2>Workshop hours a month</h2>
					<div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-4">
						<label className="flex min-w-0 flex-col gap-2">
							<span className="text-body font-bold">Production team</span>
							<input
								value={String(initial.productionCount)}
								disabled
								readOnly
								className={cn(controlClass, "h-10 tabular")}
							/>
							<small className="text-small text-fg-tertiary">
								{initial.productionCount === 1 ? "Person" : "People"}, from{" "}
								<Link href="/staff">Staff</Link>
							</small>
						</label>

						<label className="flex min-w-0 flex-col gap-2">
							<span className="text-body font-bold">Hours each a month</span>
							<input
								inputMode="numeric"
								aria-invalid={!!errors.hoursEach || undefined}
								className={cn(
									controlClass,
									"h-10 tabular",
									errors.hoursEach && "border-danger-fg",
								)}
								{...register("hoursEach", {
									required: "Hours per month is required",
									validate: (v) => {
										const n = parseAmount(v);
										if (Number.isNaN(n) || n <= 0)
											return "Hours per month must be above 0";
										if (n > 744) return "Hours per month cannot exceed 744";
										return true;
									},
								})}
							/>
							<small
								className={cn(
									"text-small",
									errors.hoursEach ? "text-danger-fg" : "text-fg-tertiary",
								)}
							>
								{errors.hoursEach?.message ?? "8 hours a day, 5 days a week"}
							</small>
						</label>
					</div>
				</Card>

				<aside
					aria-label="Workshop overhead per hour"
					className="flex min-w-0 flex-col gap-6"
				>
					<Card className="gap-4">
						<h2>Workshop overhead per hour</h2>
						<span
							aria-live="polite"
							className="font-display text-[32px] leading-none font-bold text-accent-fg tabular"
						>
							{wholeNaira(rate)}
						</span>
						<dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-body">
							{rows.map(([k, v]) => (
								<div key={k} className="contents">
									<dt className="text-fg-secondary">{k}</dt>
									<dd className="text-end tabular">{v}</dd>
								</div>
							))}
							<dt className="border-t border-line pt-1.5 font-bold">
								Monthly overhead
							</dt>
							<dd className="border-t border-line pt-1.5 text-end font-bold tabular">
								{wholeNaira(monthly)}
							</dd>
							<dt className="text-fg-secondary">÷ workshop hours</dt>
							<dd className="text-end tabular">
								{workshopHours.toLocaleString("en-NG")} h
							</dd>
						</dl>
						{initial.productionCount === 0 ? (
							<p className="text-small text-fg-tertiary">
								Add production staff on <Link href="/staff">Staff</Link> to divide
								monthly overhead across workshop hours.
							</p>
						) : (
							<p className="text-small text-fg-tertiary">
								Every production hour on a piece carries this much. A 3-seater sofa
								takes {SOFA_HOURS} hours, so it carries{" "}
								{wholeNaira(Math.round(rate) * SOFA_HOURS)}.
							</p>
						)}
					</Card>
				</aside>
			</div>

			<div className="flex flex-wrap items-center justify-end gap-3">
				<span className="text-small text-fg-tertiary">
					Changes apply to new quotes. Quotes already sent keep their prices.
				</span>
				<Button type="submit" variant="primary" disabled={saving}>
					{saving ? "Saving…" : "Save overheads"}
				</Button>
			</div>
		</form>
	);
}
