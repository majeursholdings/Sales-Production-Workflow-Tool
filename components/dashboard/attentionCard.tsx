"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { logQuoteFollowUpAction } from "@/app/(dashboard)/quotes/actions";
import { Badge } from "@/components/common/badge";
import { LinkButton } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import FollowUpMenu from "@/components/common/followUpMenu";
import type { AttentionItem } from "@/lib/dashboard";

/** "Needs your attention": what's waiting on this person, each with the button that deals with it. */
export default function AttentionCard({ items }: { items: AttentionItem[] }) {
	const router = useRouter();
	// Marks the row as followed up immediately while persisting the log to quote_activity.
	const [followed, setFollowed] = useState<string[]>([]);

	const handleFollowed = (itemId: string, quoteNumber: string) => {
		setFollowed((ids) => (ids.includes(itemId) ? ids : [...ids, itemId]));
		void logQuoteFollowUpAction(quoteNumber).then((res) => {
			if (res.ok) router.refresh();
		});
	};

	return (
		<Card>
			<div className="flex items-center gap-3">
				<h2 className="flex-1">Needs your attention</h2>
				<span className="text-small text-fg-tertiary">
					{items.length} {items.length === 1 ? "item" : "items"}
				</span>
			</div>
			{items.length === 0 && (
				<p className="text-body text-fg-secondary">
					Nothing needs your attention right now.
				</p>
			)}
			<ul className="flex flex-col">
				{items.map((item) => {
					const done = followed.includes(item.id);
					return (
						<li
							key={item.id}
							className="flex flex-wrap items-center gap-3 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0"
						>
							<Badge variant={done ? "neutral" : item.tone}>
								{done ? "Followed up" : item.tag}
							</Badge>
							<span className="flex min-w-0 flex-1 basis-60 flex-col">
								<strong className="text-fg">{item.title}</strong>
								<span className="text-small text-fg-secondary">{item.detail}</span>
							</span>
							{item.followUp ? (
								<FollowUpMenu
									client={item.followUp.client}
									email={item.followUp.email}
									whatsapp={item.followUp.whatsapp}
									phone={item.followUp.phone}
									phoneLabel={item.followUp.phoneLabel}
									subject={item.followUp.subject}
									message={item.followUp.message}
									open={{
										label: "Open quote",
										onSelect: () => router.push(item.href),
									}}
									onFollowed={() =>
										handleFollowed(item.id, item.followUp!.quoteNumber)
									}
								/>
							) : (
								<LinkButton href={item.href} size="sm">
									{item.cta}
								</LinkButton>
							)}
						</li>
					);
				})}
			</ul>
		</Card>
	);
}
