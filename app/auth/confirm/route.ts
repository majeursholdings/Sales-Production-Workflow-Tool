import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { appUrl } from "@/lib/appUrl";
import { afterLinkSignIn } from "@/lib/linkSignIn";
import { safeNextPath } from "@/lib/safeRedirect";
import { createClient } from "@/utils/supabase/server";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
	"signup",
	"invite",
	"magiclink",
	"recovery",
	"email_change",
	"email",
]);

export async function GET(request: NextRequest) {
	const { searchParams } = request.nextUrl;
	const origin = await appUrl().catch(() => request.nextUrl.origin);
	const tokenHash = searchParams.get("token_hash");
	const type = searchParams.get("type");
	const code = searchParams.get("code");

	const defaultNext =
		type === "recovery" || type === "invite" ? "/forgot-password?mode=reset" : "/";
	const next = safeNextPath(searchParams.get("next"), defaultNext);

	const supabase = await createClient();

	if (tokenHash && type && ALLOWED_OTP_TYPES.has(type as EmailOtpType)) {
		const { error } = await supabase.auth.verifyOtp({
			type: type as EmailOtpType,
			token_hash: tokenHash,
		});
		if (!error) {
			await afterLinkSignIn(supabase, type === "email" || type === "magiclink");
			return NextResponse.redirect(`${origin}${next}`);
		}
	} else if (code) {
		const { error } = await supabase.auth.exchangeCodeForSession(code);
		if (!error) {
			await afterLinkSignIn(supabase, false);
			return NextResponse.redirect(`${origin}${next}`);
		}
	}

	return NextResponse.redirect(`${origin}/login?error=invalid_link`);
}
