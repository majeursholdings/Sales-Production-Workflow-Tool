"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import MainForm from "@/components/forms";
import { validators } from "@/components/forms/form.validators";
import type { FormFieldConfig } from "@/components/forms/types";
import { sendVerificationCode, signIn } from "@/lib/auth";
import { safeNextPath } from "@/lib/safeRedirect";
import { AuthAlert, AuthHeading, AuthNote } from "./authParts";

type LoginValues = { email: string; password: string; remember: boolean };

const QUERY_ERRORS: Record<string, string> = {
	deactivated: "Your account has been deactivated. Ask your MD or GM to restore your access.",
	no_role:
		"Your account does not have a role assigned yet. Ask your MD or GM to finish setting up your access in Team & access.",
	invalid_link: "That sign-in or reset link has expired or already been used. Request a new one.",
	invite_expired:
		"That invite link has expired or was already used. Ask your MD or GM to resend your invite.",
	session_expired: "Your session has ended. Sign in again to continue.",
	locked: "This account is locked after too many incorrect passwords, and you've been signed out everywhere. Ask your MD or GM to unlock it in Team & access. They'll email you a sign-in link.",
};

const fields: FormFieldConfig[] = [
	{
		name: "email",
		type: "email",
		label: "Work email",
		placeholder: "name@majeursholdings.com",
		autoComplete: "username",
		validation: validators.email(),
	},
	{
		name: "password",
		type: "password",
		label: "Password",
		placeholder: "Enter your password",
		autoComplete: "current-password",
		validation: validators.required("Password"),
	},
	{
		name: "remember",
		type: "checkbox",
		label: "Keep me signed in on this computer",
		defaultValue: false,
		trailingSlot: <Link href="/forgot-password">Forgot password?</Link>,
	},
];

export default function LoginForm() {
	const searchParams = useSearchParams();
	const queryError = searchParams.get("error");
	const nextPath = safeNextPath(searchParams.get("next"));

	const [error, setError] = useState<string | null>(
		queryError ? (QUERY_ERRORS[queryError] ?? null) : null,
	);
	const [pending, setPending] = useState(false);

	const onSubmit = async (values: LoginValues) => {
		setError(null);
		setPending(true);
		const result = await signIn(values);
		if (!result.ok) {
			setError(result.message);
			setPending(false);
			return;
		}
		// Email codes only: send the code now, so it's waiting when the verify page opens
		if (result.requiresMfa && !result.methods.app && result.methods.email) {
			await sendVerificationCode();
		}
		// A full page load (not a client-side push) starts the browser's Supabase
		// client fresh with the new session. Staying "pending" stops a second submit.
		window.location.assign(
			result.requiresMfa
				? nextPath === "/"
					? "/verify"
					: `/verify?next=${encodeURIComponent(nextPath)}`
				: nextPath,
		);
	};

	return (
		<>
			<AuthHeading title="Sign in">
				Use the work email your MD or GM set up for you.
			</AuthHeading>
			{error && <AuthAlert>{error}</AuthAlert>}
			<MainForm<LoginValues>
				fields={fields}
				onSubmit={onSubmit}
				submitLabel="Sign in"
				isLoading={pending}
				hideRequiredMarks
			/>
			<AuthNote className="text-center">
				Trouble signing in? Ask your MD or GM to reset your access in Team &amp; access.
			</AuthNote>
		</>
	);
}
