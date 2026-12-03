"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { saveBuilderQuoteAction, type SavedBuilderQuote } from "@/app/(dashboard)/quotes/actions";
import type { QuoteDraft } from "@/lib/quoteBuilder";
import { updateDraft } from "@/lib/quoteDraft";

export type QuoteDeliveryOptions = {
	toEmail?: string;
	cc?: string;
	message?: string;
};

/** Why the draft can't be saved yet, or null when it can. */
export function cannotSave(draft: QuoteDraft): string | null {
	if (draft.sent) return "This quote was already sent.";
	if (!draft.client) return "Choose a client first.";
	if (draft.items.length === 0) return "Add at least one furniture item first.";
	return null;
}

/** Saves the draft as a draft quote, or sends it; the saved number and dates go back into the draft. */
export function useSaveQuote() {
	const [saving, startSaving] = useTransition();

	const save = (
		draft: QuoteDraft,
		send: boolean,
		onSaved?: (saved: SavedBuilderQuote) => void,
		delivery?: QuoteDeliveryOptions,
	) => {
		const blocked = cannotSave(draft);
		if (blocked || !draft.client) {
			toast.error(blocked ?? "Choose a client first.");
			return;
		}
		const client = draft.client;
		startSaving(async () => {
			const result = await saveBuilderQuoteAction(
				{
					quoteNumber: draft.quoteNumber,
					clientId: client.id,
					items: draft.items,
					qty: draft.qty,
					removedParts: draft.removedParts,
					hours: draft.hours,
					projectCosts: draft.projectCosts,
					discount: draft.discount,
					discountReason: draft.discountReason,
					currency: draft.currency,
					delivery,
				},
				send,
			);
			if (!result.ok) {
				toast.error(result.message);
				return;
			}
			const { quoteNumber, issued, validUntil, status, emailSent, emailError } = result.data;
			updateDraft({
				quoteNumber,
				savedHeader: { number: quoteNumber, issued, validUntil },
				sent: status === "sent",
			});
			if (send) {
				if (emailSent) {
					toast.success(`Quote ${quoteNumber} sent and emailed to the client.`);
				} else if (emailError) {
					toast.warning(
						`Quote ${quoteNumber} saved as Sent, but email failed: ${emailError}`,
					);
				} else {
					toast.success(`Quote ${quoteNumber} marked as sent.`);
				}
			} else {
				toast.success(`Draft ${quoteNumber} saved.`);
			}
			onSaved?.(result.data);
		});
	};

	return { save, saving };
}
