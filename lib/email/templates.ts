import type { BankDetails, CompanyDetails } from "@/lib/companySettings";
import type { Email } from "./mailer";

/**
 * The emails the app sends. Plain, table-free HTML with inline styles (what
 * email clients handle), plus a text version. Anything a person typed (names)
 * is escaped.
 */

const CHARCOAL = "#373435";
const GOLD = "#b5933e";

const ENTITIES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

function escape(value: string): string {
	return value.replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

function paragraphs(text: string): string {
	return text
		.trim()
		.split(/\n{2,}/)
		.filter(Boolean)
		.map((p) => `<p style="margin:0 0 12px">${escape(p).replace(/\n/g, "<br>")}</p>`)
		.join("");
}

function layout(title: string, body: string, brandName = "MAJEURS"): string {
	return `<!doctype html><html><body style="margin:0;padding:24px;background:#f5f4f2;font-family:Arial,Helvetica,sans-serif;color:${CHARCOAL}">
<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:8px;overflow:hidden">
<div style="background:${CHARCOAL};padding:20px 28px;color:#fefdfd;font-size:18px;font-weight:bold;letter-spacing:0.04em">${escape(brandName.toUpperCase())}<div style="height:3px;width:40px;background:${GOLD};margin-top:10px"></div></div>
<div style="padding:28px;font-size:15px;line-height:1.55">
<h1 style="font-size:20px;margin:0 0 16px">${title}</h1>
${body}
</div></div></body></html>`;
}

function button(href: string, label: string): string {
	return `<p style="margin:24px 0"><a href="${escape(href)}" style="display:inline-block;background:${CHARCOAL};color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:6px">${label}</a></p>
<p style="font-size:13px;color:#6b6766">Or paste this link into your browser:<br><span style="word-break:break-all">${escape(href)}</span></p>`;
}

const muted = (text: string) => `<p style="font-size:13px;color:#6b6766">${text}</p>`;

const APP_NAME = "Quote Automation Tool";

type EmailActor = {
	name: string;
	role?: string;
};

type AuthEmailOptions = {
	from?: string;
	brandName?: string;
};

export type InviteEmailOptions = AuthEmailOptions & {
	invitedBy?: EmailActor;
	assignedRole?: string;
};

export type UnlockEmailOptions = AuthEmailOptions & {
	unlockedBy?: EmailActor;
};

export type PasswordResetEmailOptions = AuthEmailOptions & {
	requestedBy?: EmailActor;
};

function formatActorHtml(actor: EmailActor): string {
	const name = escape(actor.name.trim());
	const role = actor.role?.trim();
	return role ? `<strong>${name}</strong> (${escape(role)})` : `<strong>${name}</strong>`;
}

function formatActorText(actor: EmailActor): string {
	const name = actor.name.trim();
	const role = actor.role?.trim();
	return role ? `${name} (${role})` : name;
}

/** Two-step sign-in code. A code only, never a link, so it can't sign anyone in without the password. */
export function signInCodeEmail(to: string, code: string, options?: AuthEmailOptions): Email {
	const brand = options?.brandName?.trim() || "Majeurs";
	const product = `${brand} ${APP_NAME}`;
	return {
		to,
		from: options?.from,
		subject: `${code} is your ${APP_NAME} sign-in code`,
		html: layout(
			"Your sign-in code",
			`<p>Enter this code to finish signing in to the <strong>${escape(product)}</strong>:</p>
<p style="font-size:30px;font-weight:bold;letter-spacing:8px;margin:20px 0">${escape(code)}</p>
<p>It expires in 10 minutes and works once.</p>
${muted("If you didn't try to sign in, someone may know your password. Change it in Settings → Security, or notify your administrator.")}`,
			brand,
		),
		text: `Your ${product} sign-in code is ${code}. It expires in 10 minutes and works once.\n\nIf you didn't try to sign in, someone may know your password. Change it in Settings → Security, or notify your administrator.`,
	};
}

export function inviteEmail(
	to: string,
	fullName: string,
	link: string,
	options?: InviteEmailOptions,
): Email {
	const first = fullName.trim().split(/\s+/)[0] || "there";
	const brand = options?.brandName?.trim() || "Majeurs";
	const product = `${brand} ${APP_NAME}`;
	const assignedRole = options?.assignedRole?.trim();
	const roleHtml = assignedRole ? ` as <strong>${escape(assignedRole)}</strong>` : "";
	const roleText = assignedRole ? ` as ${assignedRole}` : "";

	const introHtml = options?.invitedBy?.name?.trim()
		? `${formatActorHtml(options.invitedBy)} has invited you to join the <strong>${escape(product)}</strong>${roleHtml}. Use the button below to set your password and activate your account.`
		: `You've been invited to join the <strong>${escape(product)}</strong>${roleHtml}. Use the button below to set your password and activate your account.`;

	const introText = options?.invitedBy?.name?.trim()
		? `${formatActorText(options.invitedBy)} has invited you to join the ${product}${roleText}. Set your password and activate your account here (the link works for 48 hours):`
		: `You've been invited to join the ${product}${roleText}. Set your password and activate your account here (the link works for 48 hours):`;

	return {
		to,
		from: options?.from,
		subject: `${APP_NAME} Invite — ${brand}`,
		html: layout(
			`Welcome, ${escape(first)}`,
			`<p>${introHtml}</p>
${button(link, "Set up my account")}
<p>This invite link works for 48 hours. Two-step sign-in codes will be sent to this email address by default, and you can also add an authenticator app after signing in.</p>
${muted(`If you weren't expecting an invite to the ${escape(product)}, you can ignore this email.`)}`,
			brand,
		),
		text: `Welcome, ${first}.\n\n${introText}\n${link}\n\nTwo-step sign-in codes will be sent to this email address by default.\n\nIf you weren't expecting an invite to the ${product}, you can ignore this email.`,
	};
}

export function unlockEmail(to: string, link: string, options?: UnlockEmailOptions): Email {
	const brand = options?.brandName?.trim() || "Majeurs";
	const product = `${brand} ${APP_NAME}`;
	const actorHtml = options?.unlockedBy?.name?.trim()
		? `${formatActorHtml(options.unlockedBy)} has unlocked it for you.`
		: "An administrator has unlocked it for you.";
	const actorText = options?.unlockedBy?.name?.trim()
		? `${formatActorText(options.unlockedBy)} has unlocked it for you.`
		: "An administrator has unlocked it for you.";

	return {
		to,
		from: options?.from,
		subject: `${APP_NAME} Account Unlocked — ${brand}`,
		html: layout(
			"Your account is unlocked",
			`<p>Your <strong>${escape(product)}</strong> account was locked after 5 incorrect passwords and signed out everywhere. ${actorHtml}</p>
${button(link, `Sign in to ${escape(APP_NAME)}`)}
<p>The link expires in 10 minutes and works once. Once you're in, we'll ask whether the incorrect passwords were you. If they weren't, you'll set a new, stronger password.</p>
${muted("If you didn't expect this, contact your administrator straight away.")}`,
			brand,
		),
		text: `Your ${product} account was locked after 5 incorrect passwords and signed out everywhere. ${actorText}\n\nSign in (the link expires in 10 minutes and works once):\n${link}\n\nOnce you're in, we'll ask whether the incorrect passwords were you.`,
	};
}

export function passwordResetEmail(
	to: string,
	link: string,
	options?: PasswordResetEmailOptions,
): Email {
	const brand = options?.brandName?.trim() || "Majeurs";
	const product = `${brand} ${APP_NAME}`;
	const introHtml = options?.requestedBy?.name?.trim()
		? `${formatActorHtml(options.requestedBy)} sent you a password reset link for your <strong>${escape(product)}</strong> account. Use the button below to choose a new password.`
		: `Use the button below to choose a new password for your <strong>${escape(product)}</strong> account.`;
	const introText = options?.requestedBy?.name?.trim()
		? `${formatActorText(options.requestedBy)} sent you a password reset link for your ${product} account (the link expires in 10 minutes and works once):`
		: `Choose a new password for your ${product} account (the link expires in 10 minutes and works once):`;

	return {
		to,
		from: options?.from,
		subject: `Reset your ${APP_NAME} password — ${brand}`,
		html: layout(
			"Reset your password",
			`<p>${introHtml}</p>
${button(link, "Choose a new password")}
<p>The link expires in 10 minutes and works once.</p>
${muted("If you didn't ask for this, you can ignore this email. Your password won't change.")}`,
			brand,
		),
		text: `${introText}\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
	};
}

function bankLines(bank: BankDetails, preferUsd = false): string[] {
	const out: string[] = [];
	const ngn =
		bank.ngnBank && bank.ngnAccountNumber
			? `NGN: ${bank.ngnBank} · ${bank.ngnAccountNumber}${bank.ngnAccountName ? ` · ${bank.ngnAccountName}` : ""}`
			: null;
	const usd =
		bank.usdBank && bank.usdAccountNumber
			? `USD: ${bank.usdBank} · ${bank.usdAccountNumber}${bank.ngnAccountName ? ` · ${bank.ngnAccountName}` : ""}${bank.swift ? ` · SWIFT ${bank.swift}` : ""}`
			: null;
	if (preferUsd) {
		if (usd) out.push(usd);
		if (ngn) out.push(ngn);
	} else {
		if (ngn) out.push(ngn);
		if (usd) out.push(usd);
	}
	return out;
}

function companyFooterLines(company: CompanyDetails): string[] {
	const legal = [
		company.registeredName || company.tradingName,
		company.rcNumber ? `RC ${company.rcNumber.replace(/^RC\s*/i, "")}` : null,
		company.tin ? `TIN ${company.tin.replace(/^TIN\s*/i, "")}` : null,
	]
		.filter(Boolean)
		.join(" · ");
	const contact = [company.address, company.phone, company.website].filter(Boolean).join(" · ");
	return [legal, contact].filter(Boolean);
}

export function quoteClientEmail({
	to,
	from,
	replyTo,
	cc,
	quoteNumber,
	validUntil,
	currency,
	message,
	lines,
	subtotalFormatted,
	vatLabel,
	vatFormatted,
	totalFormatted,
	depositLabel,
	depositFormatted,
	company,
	bank,
	quoteTerms,
	signature,
}: {
	to: string;
	from?: string;
	replyTo?: string;
	cc?: string[];
	quoteNumber: string;
	validUntil: string;
	currency: "NGN" | "USD";
	message: string;
	lines: { name: string; qty: number; amountFormatted: string }[];
	subtotalFormatted: string;
	vatLabel: string;
	vatFormatted: string;
	totalFormatted: string;
	depositLabel: string;
	depositFormatted: string;
	company: CompanyDetails;
	bank: BankDetails;
	quoteTerms: string;
	signature: string;
}): Email {
	const brand = company.tradingName || "Majeurs";
	const payment = bankLines(bank, currency === "USD");
	const footer = companyFooterLines(company);

	const itemsHtml = lines
		.map(
			(l) =>
				`<div style="display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #e8e6e3"><span><strong>${escape(l.name)}</strong> × ${l.qty}</span><span style="white-space:nowrap">${escape(l.amountFormatted)}</span></div>`,
		)
		.join("");
	const itemsText = lines.map((l) => `- ${l.name} × ${l.qty}: ${l.amountFormatted}`).join("\n");

	const bodyHtml = `${paragraphs(message)}
<div style="margin:20px 0;padding:16px;background:#f9f8f6;border:1px solid #e8e6e3;border-radius:6px">
<p style="margin:0 0 8px;font-size:13px;color:#6b6766;text-transform:uppercase;letter-spacing:0.06em"><strong>Quote ${escape(quoteNumber)}</strong> · Valid until ${escape(validUntil)}</p>
${itemsHtml}
<div style="padding-top:10px;font-size:14px">
<div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${escape(subtotalFormatted)}</span></div>
<div style="display:flex;justify-content:space-between"><span>${escape(vatLabel)}</span><span>${escape(vatFormatted)}</span></div>
<div style="display:flex;justify-content:space-between;font-weight:bold;padding-top:6px;margin-top:6px;border-top:1px solid #e8e6e3"><span>Total</span><span>${escape(totalFormatted)}</span></div>
<div style="display:flex;justify-content:space-between;color:#6e4022;font-weight:bold;padding-top:4px"><span>${escape(depositLabel)}</span><span>${escape(depositFormatted)}</span></div>
</div>
</div>
${payment.length > 0 ? `<p style="margin:16px 0 8px"><strong>How to pay</strong><br>${payment.map(escape).join("<br>")}</p>` : ""}
${quoteTerms ? muted(escape(quoteTerms).replace(/\n/g, "<br>")) : ""}
${signature ? `<div style="margin-top:20px;padding-top:14px;border-top:1px solid #e8e6e3;font-size:14px">${paragraphs(signature)}</div>` : ""}
${footer.length > 0 ? `<div style="margin-top:16px;font-size:12px;color:#6b6766">${footer.map(escape).join("<br>")}</div>` : ""}`;

	const textParts = [
		message.trim(),
		`Quote ${quoteNumber} (valid until ${validUntil})\n${itemsText}\nSubtotal: ${subtotalFormatted}\n${vatLabel}: ${vatFormatted}\nTotal: ${totalFormatted}\n${depositLabel}: ${depositFormatted}`,
		payment.length > 0 ? `How to pay:\n${payment.join("\n")}` : "",
		quoteTerms.trim(),
		signature.trim(),
		footer.join("\n"),
	].filter(Boolean);

	return {
		to,
		from,
		replyTo,
		cc: cc?.length ? cc : undefined,
		subject: `Your ${brand} quote ${quoteNumber}`,
		html: layout(`Quote ${escape(quoteNumber)}`, bodyHtml, brand),
		text: textParts.join("\n\n"),
	};
}

export function invoiceClientEmail({
	to,
	from,
	replyTo,
	cc,
	invoiceNumber,
	quoteRef,
	lines,
	subtotalFormatted,
	vatLabel,
	vatFormatted,
	totalFormatted,
	paidFormatted,
	balanceFormatted,
	company,
	bank,
	invoiceFooter,
	signature,
}: {
	to: string;
	from?: string;
	replyTo?: string;
	cc?: string[];
	invoiceNumber: string;
	quoteRef: string;
	lines: { name: string; qty: number; amountFormatted: string }[];
	subtotalFormatted: string;
	vatLabel: string;
	vatFormatted: string;
	totalFormatted: string;
	paidFormatted: string;
	balanceFormatted: string;
	company: CompanyDetails;
	bank: BankDetails;
	invoiceFooter: string;
	signature: string;
}): Email {
	const brand = company.tradingName || "Majeurs";
	const payment = bankLines(bank, false);
	const footer = companyFooterLines(company);

	const itemsHtml = lines
		.map(
			(l) =>
				`<div style="display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #e8e6e3"><span><strong>${escape(l.name)}</strong> × ${l.qty}</span><span style="white-space:nowrap">${escape(l.amountFormatted)}</span></div>`,
		)
		.join("");
	const itemsText = lines.map((l) => `- ${l.name} × ${l.qty}: ${l.amountFormatted}`).join("\n");

	const bodyHtml = `<p>Here is your invoice <strong>${escape(invoiceNumber)}</strong> for ${escape(quoteRef)}.</p>
<div style="margin:20px 0;padding:16px;background:#f9f8f6;border:1px solid #e8e6e3;border-radius:6px">
${itemsHtml}
<div style="padding-top:10px;font-size:14px">
<div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${escape(subtotalFormatted)}</span></div>
<div style="display:flex;justify-content:space-between"><span>${escape(vatLabel)}</span><span>${escape(vatFormatted)}</span></div>
<div style="display:flex;justify-content:space-between;font-weight:bold;padding-top:6px;margin-top:6px;border-top:1px solid #e8e6e3"><span>Total</span><span>${escape(totalFormatted)}</span></div>
<div style="display:flex;justify-content:space-between;color:#1b6b3a"><span>Paid to date</span><span>− ${escape(paidFormatted)}</span></div>
<div style="display:flex;justify-content:space-between;font-weight:bold;padding-top:6px;margin-top:6px;border-top:1px solid #e8e6e3"><span>Balance due</span><span>${escape(balanceFormatted)}</span></div>
</div>
</div>
${payment.length > 0 ? `<p style="margin:16px 0 8px"><strong>How to pay</strong><br>${payment.map(escape).join("<br>")}<br>Use ${escape(invoiceNumber)} as the transfer reference.</p>` : ""}
${invoiceFooter ? muted(escape(invoiceFooter).replace(/\n/g, "<br>")) : ""}
${signature ? `<div style="margin-top:20px;padding-top:14px;border-top:1px solid #e8e6e3;font-size:14px">${paragraphs(signature)}</div>` : ""}
${footer.length > 0 ? `<div style="margin-top:16px;font-size:12px;color:#6b6766">${footer.map(escape).join("<br>")}</div>` : ""}`;

	const textParts = [
		`Invoice ${invoiceNumber} (${quoteRef})`,
		`${itemsText}\nSubtotal: ${subtotalFormatted}\n${vatLabel}: ${vatFormatted}\nTotal: ${totalFormatted}\nPaid to date: ${paidFormatted}\nBalance due: ${balanceFormatted}`,
		payment.length > 0
			? `How to pay (use ${invoiceNumber} as reference):\n${payment.join("\n")}`
			: "",
		invoiceFooter.trim(),
		signature.trim(),
		footer.join("\n"),
	].filter(Boolean);

	return {
		to,
		from,
		replyTo,
		cc: cc?.length ? cc : undefined,
		subject: `${brand} invoice ${invoiceNumber}`,
		html: layout(`Invoice ${escape(invoiceNumber)}`, bodyHtml, brand),
		text: textParts.join("\n\n"),
	};
}

export function purchaseOrderSupplierEmail({
	to,
	from,
	replyTo,
	cc,
	poNumber,
	supplierName,
	contactName,
	expectedLabel,
	deliverTo,
	paymentTerms,
	note,
	lines,
	totalFormatted,
	company,
	signature,
}: {
	to: string;
	from?: string;
	replyTo?: string;
	cc?: string[];
	poNumber: string;
	supplierName: string;
	contactName?: string;
	expectedLabel?: string;
	deliverTo: string;
	paymentTerms: string;
	note?: string;
	lines: {
		sku: string;
		name: string;
		qtyLabel: string;
		unitCostFormatted: string;
		totalFormatted: string;
	}[];
	totalFormatted: string;
	company: CompanyDetails;
	signature: string;
}): Email {
	const brand = company.tradingName || "Majeurs";
	const footer = companyFooterLines(company);
	const greeting = contactName?.trim()
		? `Hello ${contactName.trim()},`
		: `Hello ${supplierName},`;

	const itemsHtml = lines
		.map(
			(l) =>
				`<div style="display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #e8e6e3"><span><strong>${escape(l.name)}</strong> (${escape(l.sku)}) × ${escape(l.qtyLabel)}<br><span style="font-size:12px;color:#6b6766">${escape(l.unitCostFormatted)} per unit</span></span><span style="white-space:nowrap;font-weight:bold">${escape(l.totalFormatted)}</span></div>`,
		)
		.join("");
	const itemsText = lines
		.map(
			(l) =>
				`- ${l.name} (${l.sku}) × ${l.qtyLabel} @ ${l.unitCostFormatted} = ${l.totalFormatted}`,
		)
		.join("\n");

	const metaLines = [
		expectedLabel ? `Expected delivery: ${expectedLabel}` : "",
		deliverTo ? `Deliver to: ${deliverTo}` : "",
		paymentTerms ? `Payment terms: ${paymentTerms}` : "",
	].filter(Boolean);

	const bodyHtml = `<p>${escape(greeting)}</p>
<p>Please find our purchase order <strong>${escape(poNumber)}</strong> from ${escape(brand)} below.</p>
<div style="margin:20px 0;padding:16px;background:#f9f8f6;border:1px solid #e8e6e3;border-radius:6px">
${itemsHtml}
<div style="display:flex;justify-content:space-between;font-weight:bold;padding-top:10px;margin-top:4px;font-size:15px"><span>Total</span><span>${escape(totalFormatted)}</span></div>
</div>
${metaLines.length > 0 ? `<p style="margin:16px 0">${metaLines.map(escape).join("<br>")}</p>` : ""}
${note?.trim() ? `<div style="margin:16px 0;padding:12px 14px;background:#f9f8f6;border-left:3px solid ${GOLD};font-size:14px"><strong>Note:</strong><br>${escape(note.trim()).replace(/\n/g, "<br>")}</div>` : ""}
<p>Please reply to confirm availability and delivery date.</p>
${signature ? `<div style="margin-top:20px;padding-top:14px;border-top:1px solid #e8e6e3;font-size:14px">${paragraphs(signature)}</div>` : ""}
${footer.length > 0 ? `<div style="margin-top:16px;font-size:12px;color:#6b6766">${footer.map(escape).join("<br>")}</div>` : ""}`;

	const textParts = [
		greeting,
		`Purchase Order ${poNumber} from ${brand}`,
		`${itemsText}\nTotal: ${totalFormatted}`,
		metaLines.join("\n"),
		note?.trim() ? `Note: ${note.trim()}` : "",
		"Please reply to confirm availability and delivery date.",
		signature.trim(),
		footer.join("\n"),
	].filter(Boolean);

	return {
		to,
		from,
		replyTo,
		cc: cc?.length ? cc : undefined,
		subject: `${brand} Purchase Order ${poNumber}`,
		html: layout(`Purchase Order ${escape(poNumber)}`, bodyHtml, brand),
		text: textParts.join("\n\n"),
	};
}

export function notificationEmail({
	to,
	from,
	brandName,
	title,
	body,
	link,
}: {
	to: string;
	from?: string;
	brandName?: string;
	title: string;
	body: string;
	link?: string;
}): Email {
	const brand = brandName || "Majeurs";
	return {
		to,
		from,
		subject: `${brand}: ${title}`,
		html: layout(
			escape(title),
			`${paragraphs(body)}${link ? button(link, "Open in app") : ""}${muted("Manage these alerts in Settings → Notifications.")}`,
			brand,
		),
		text: [
			title,
			body,
			link ? `Open: ${link}` : "",
			"Manage alerts in Settings → Notifications.",
		]
			.filter(Boolean)
			.join("\n\n"),
	};
}
