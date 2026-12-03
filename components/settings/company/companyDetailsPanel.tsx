"use client";

import { useCallback, useId, useRef, useState } from "react";
import dayjs from "dayjs";
import { AlertCircle, Image as ImageIcon, Trash2, Upload } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/common/buttons";
import { ConfirmDialog } from "@/components/common/modal";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import type { FormFieldConfig } from "@/components/forms/types";
import { addressLine } from "@/lib/address";
import { cn } from "@/lib/cn";
import { IDLE_OPTIONS, type CompanySettings } from "@/lib/companySettings";
import {
	saveCompanyDetailsAction,
	saveCompanyLogoAction,
	saveSignInPolicyAction,
} from "@/app/(dashboard)/(settings)/settings/actions";
import AddressesPanel from "./addressesPanel";
import { optionalPhone } from "./rules";
import { RecentChanges, SaveRow, SettingsCard, lockFields, useSettingsSave } from "./settingsCard";

type DetailsValues = {
	tradingName: string;
	registeredName: string;
	rcNumber: string;
	tin: string;
	documentAddressId: string;
	phone: string;
	whatsapp: string;
	website: string;
};

type SignInValues = { requireTwoStep: boolean; idleHours: string };

const LOGO_ACCEPT = "image/png, image/svg+xml, image/jpeg, image/webp";
const LOGO_ALLOWED_TYPES = new Set(["image/png", "image/svg+xml", "image/jpeg", "image/webp"]);
const LOGO_MAX_BYTES = 900 * 1024;

/** Company details: the name, numbers and contacts printed on every document, and sign-in rules for everyone. */
export default function CompanyDetailsPanel({
	settings,
	now,
	canEdit,
}: {
	settings: CompanySettings;
	now: string;
	/** MD or GM. Accounting sees the settings read-only. */
	canEdit: boolean;
}) {
	const readOnly = !canEdit;
	const { details, signIn } = settings;
	const logoSave = useSettingsSave();
	const detailsSave = useSettingsSave();
	const signInSave = useSettingsSave();

	const logoInputId = useId();
	const [savedLogoUrl, setSavedLogoUrl] = useState(details.logoUrl);
	const [pendingLogo, setPendingLogo] = useState<{ file: File; previewUrl: string } | null>(null);
	const [changingLogo, setChangingLogo] = useState(false);
	const [confirmingRemove, setConfirmingRemove] = useState(false);
	const [logoError, setLogoError] = useState<string | null>(null);
	const [isDraggingLogo, setIsDraggingLogo] = useState(false);

	// Track the active object URL so replacements and unmount release it without useEffect.
	const pendingLogoRef = useRef(pendingLogo);
	const updatePendingLogo = (next: { file: File; previewUrl: string } | null) => {
		if (pendingLogoRef.current) URL.revokeObjectURL(pendingLogoRef.current.previewUrl);
		pendingLogoRef.current = next;
		setPendingLogo(next);
	};
	const releaseLogoOnUnmount = useCallback(
		() => () => {
			if (pendingLogoRef.current) {
				URL.revokeObjectURL(pendingLogoRef.current.previewUrl);
				pendingLogoRef.current = null;
			}
		},
		[],
	);

	const pickLogoFile = (file: File | undefined) => {
		if (!file) return;
		if (!LOGO_ALLOWED_TYPES.has(file.type.toLowerCase())) {
			setLogoError("The logo must be a PNG, SVG, JPEG or WebP image.");
			return;
		}
		if (file.size > LOGO_MAX_BYTES) {
			setLogoError("The logo must be smaller than 900 KB.");
			return;
		}
		setLogoError(null);
		updatePendingLogo({ file, previewUrl: URL.createObjectURL(file) });
	};

	const saveLogo = () => {
		if (!pendingLogo) return;
		const data = new FormData();
		data.set("logoFile", pendingLogo.file);
		logoSave.save(
			() => saveCompanyLogoAction(data),
			"Document logo saved. New quotes and invoices use it from now on.",
			(res) => {
				setSavedLogoUrl(res.data.logoUrl);
				updatePendingLogo(null);
				setChangingLogo(false);
				setLogoError(null);
			},
		);
	};

	const removeSavedLogo = () => {
		const data = new FormData();
		data.set("logo", "remove");
		setConfirmingRemove(false);
		logoSave.save(
			() => saveCompanyLogoAction(data),
			"Document logo removed.",
			(res) => {
				setSavedLogoUrl(res.data.logoUrl);
				updatePendingLogo(null);
				setChangingLogo(false);
				setLogoError(null);
			},
		);
	};

	const cancelLogoChange = () => {
		updatePendingLogo(null);
		setChangingLogo(false);
		setLogoError(null);
	};

	const detailsForm = useForm<DetailsValues>({
		mode: "onTouched",
		defaultValues: {
			tradingName: details.tradingName,
			registeredName: details.registeredName,
			rcNumber: details.rcNumber,
			tin: details.tin,
			documentAddressId: settings.documentAddressId,
			phone: details.phone,
			whatsapp: details.whatsapp,
			website: details.website,
		},
	});
	const printedId = useWatch({ control: detailsForm.control, name: "documentAddressId" });
	const printed = settings.addresses.find((a) => a.id === printedId);
	const signInForm = useForm<SignInValues>({
		defaultValues: {
			requireTwoStep: signIn.requireTwoStep,
			idleHours: String(signIn.idleHours),
		},
	});

	const detailFields: FormFieldConfig[] = [
		{
			name: "tradingName",
			type: "text",
			label: "Trading name",
			validation: validators.required("Trading name"),
		},
		{
			name: "registeredName",
			type: "text",
			label: "Registered name",
			validation: validators.required("Registered name"),
		},
		{ name: "rcNumber", type: "text", label: "RC number", placeholder: "e.g. RC 1234567" },
		{ name: "tin", type: "text", label: "TIN", placeholder: "e.g. 12345678-0001" },
		{
			name: "documentAddressId",
			type: "select",
			label: "Address printed on documents",
			placeholder: settings.addresses.length
				? "Pick an address"
				: "Add an address below first",
			clearable: true,
			options: settings.addresses.map((a) => ({ label: a.name, value: a.id })),
			description: printed
				? `${addressLine(printed)}. Printed in the footer of every document.`
				: "Printed in the footer of every document. Add and edit addresses under Addresses below.",
		},
		{
			name: "phone",
			type: "tel",
			label: "Phone",
			placeholder: "0801 234 5678",
			validation: optionalPhone,
		},
		{
			name: "whatsapp",
			type: "tel",
			label: "WhatsApp business number",
			placeholder: "0801 234 5678",
			validation: optionalPhone,
		},
		{
			name: "website",
			type: "text",
			label: "Website",
			placeholder: "majeursholdings.com",
			validation: validators.url(),
		},
	];

	const signInFields: FormFieldConfig[] = [
		{
			name: "requireTwoStep",
			type: "checkbox",
			label: (
				<span className="flex flex-col">
					<strong>Require two-step verification for every role</strong>
					<span className="text-small text-fg-secondary">
						{signIn.requireTwoStep && signIn.twoStepFrom
							? `Required since ${dayjs(signIn.twoStepFrom).format("D MMM YYYY")}.`
							: "Starts from the day you turn it on."}{" "}
						People without it are asked to set it up at their next sign-in.
					</span>
				</span>
			),
		},
		{
			name: "idleHours",
			type: "select",
			label: "Sign people out after",
			options: IDLE_OPTIONS,
			className: "max-w-72",
			validation: validators.required("Sign-out time"),
		},
	];

	return (
		<>
			<SettingsCard
				readOnly={readOnly}
				title="Document logo"
				description="Printed on quotes, invoices and purchase orders. Charcoal lockup, SVG or PNG at least 600 px wide, under 900 KB."
			>
				<div ref={releaseLogoOnUnmount}>
					{savedLogoUrl && !changingLogo ? (
						<div className="flex flex-col items-start gap-4">
							<div className="max-w-full overflow-x-auto rounded-md border border-line bg-[#fefdfd] p-4">
								{/* Render in the logo's original dimensions without cropping or distorting aspect ratio */}
								{/* eslint-disable-next-line @next/next/no-img-element */}
								<img
									src={savedLogoUrl}
									alt={`${details.tradingName || "Company"} logo`}
									className="block h-auto w-auto max-w-full"
								/>
							</div>
							{!readOnly && (
								<div className="flex flex-wrap items-center gap-2">
									<Button
										size="sm"
										disabled={logoSave.saving}
										onClick={() => {
											setLogoError(null);
											setChangingLogo(true);
										}}
									>
										<Upload aria-hidden="true" />
										Change logo
									</Button>
									<Button
										size="sm"
										variant="danger"
										disabled={logoSave.saving}
										onClick={() => setConfirmingRemove(true)}
									>
										<Trash2 aria-hidden="true" />
										Remove logo
									</Button>
								</div>
							)}
						</div>
					) : readOnly ? (
						<span className="inline-flex h-16 w-40 items-center justify-center rounded-md border border-line bg-surface text-small text-fg-tertiary">
							No logo yet
						</span>
					) : (
						<div className="flex flex-col gap-4">
							{pendingLogo && (
								<div className="flex flex-col items-start gap-2">
									<span className="text-small font-bold text-fg-secondary">
										Preview ({pendingLogo.file.name})
									</span>
									<div className="max-w-full overflow-x-auto rounded-md border border-line bg-[#fefdfd] p-4">
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img
											src={pendingLogo.previewUrl}
											alt="Selected logo preview"
											className="block h-auto w-auto max-w-full"
										/>
									</div>
								</div>
							)}

							<label
								htmlFor={logoInputId}
								onDragOver={(e) => {
									e.preventDefault();
									setIsDraggingLogo(true);
								}}
								onDragLeave={(e) => {
									e.preventDefault();
									setIsDraggingLogo(false);
								}}
								onDrop={(e) => {
									e.preventDefault();
									setIsDraggingLogo(false);
									pickLogoFile(e.dataTransfer.files?.[0]);
								}}
								className={cn(
									"group flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed p-5 transition-colors",
									"has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus",
									isDraggingLogo && "border-focus bg-accent-subtle",
									logoError
										? "border-danger-line bg-danger-subtle"
										: "border-line-control bg-surface hover:bg-subtle",
								)}
							>
								<ImageIcon className="size-5 text-fg-tertiary" aria-hidden="true" />
								<div className="text-center">
									<span
										className={cn(
											"text-body font-bold",
											logoError
												? "text-danger-fg"
												: "text-accent-fg group-hover:underline",
										)}
									>
										{pendingLogo
											? "Choose a different file"
											: "Click to choose"}
									</span>
									<span className="text-body text-fg-secondary">
										{" "}
										or drag and drop
									</span>
								</div>
								<span className="text-center text-small text-fg-tertiary">
									PNG, SVG, JPEG or WebP, under 900 KB.
								</span>
								<input
									id={logoInputId}
									type="file"
									accept={LOGO_ACCEPT}
									className="sr-only"
									onChange={(e) => {
										pickLogoFile(e.target.files?.[0]);
										e.target.value = "";
									}}
								/>
							</label>

							{logoError && (
								<span
									role="alert"
									className="flex items-center gap-1 text-small text-danger-fg"
								>
									<AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
									{logoError}
								</span>
							)}

							{(pendingLogo || changingLogo) && (
								<div className="flex flex-wrap justify-end gap-2">
									<Button disabled={logoSave.saving} onClick={cancelLogoChange}>
										Cancel
									</Button>
									{pendingLogo && (
										<Button
											variant="primary"
											disabled={logoSave.saving}
											onClick={saveLogo}
										>
											{logoSave.saving ? "Saving…" : "Save logo"}
										</Button>
									)}
								</div>
							)}
						</div>
					)}
				</div>

				{confirmingRemove && (
					<ConfirmDialog
						title="Remove the document logo?"
						confirmLabel="Remove logo"
						onConfirm={removeSavedLogo}
						onCancel={() => setConfirmingRemove(false)}
					>
						Quotes and invoices will fall back to the default Majeurs wordmark until you
						upload another logo.
					</ConfirmDialog>
				)}
			</SettingsCard>

			<SettingsCard readOnly={readOnly} title="Company details">
				<MainForm<DetailsValues>
					methods={detailsForm}
					fields={readOnly ? lockFields(detailFields, true) : detailFields}
					rowPairs={[
						["tradingName", "registeredName"],
						["rcNumber", "tin"],
						["phone", "whatsapp"],
					]}
					hideRequiredMarks
					requireValidToSubmit={false}
					onSubmit={(v) => {
						const data = new FormData();
						for (const key of [
							"tradingName",
							"registeredName",
							"rcNumber",
							"tin",
							"documentAddressId",
							"phone",
							"whatsapp",
							"website",
						] as const) {
							data.set(key, (v[key] ?? "").trim());
						}
						detailsSave.save(
							() => saveCompanyDetailsAction(data),
							"Company details saved. New documents use them from now on.",
							() => detailsForm.reset(v),
						);
					}}
					renderFooter={() => (readOnly ? null : <SaveRow saving={detailsSave.saving} />)}
				/>
			</SettingsCard>

			<SettingsCard readOnly={readOnly} title="Sign-in security for everyone">
				<MainForm<SignInValues>
					methods={signInForm}
					fields={lockFields(signInFields, readOnly)}
					hideRequiredMarks
					requireValidToSubmit={false}
					onSubmit={(v) => {
						signInSave.save(
							() =>
								saveSignInPolicyAction({
									requireTwoStep: v.requireTwoStep,
									idleHours: Number(v.idleHours),
								}),
							"Sign-in rules saved. They apply at everyone's next sign-in.",
						);
					}}
					renderFooter={() => (readOnly ? null : <SaveRow saving={signInSave.saving} />)}
				/>
			</SettingsCard>

			<AddressesPanel
				addresses={settings.addresses}
				documentAddressId={settings.documentAddressId}
				readOnly={readOnly}
			/>

			<RecentChanges changes={settings.changes} now={now} />
		</>
	);
}
