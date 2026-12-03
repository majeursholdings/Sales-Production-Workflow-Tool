"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dayjs from "dayjs";
import { Check, CheckCheck, Settings, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
	deleteNotificationAction,
	markAllNotificationsReadAction,
	markNotificationReadAction,
} from "@/app/(dashboard)/notifications/actions";
import { Badge } from "@/components/common/badge";
import { Button, LinkButton } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import { SegmentedControl } from "@/components/common/segmented-control";
import PageTitle from "@/components/layout/pageTitle";
import PageWrapper from "@/components/layout/pageWrapper";
import { IconButton, TableState } from "@/components/tables";
import { NOTIFICATION_EVENTS } from "@/lib/notificationPrefs";
import type { AppNotification } from "@/lib/notifications";

type Filter = "all" | "unread";

const EVENT_LABELS = new Map(NOTIFICATION_EVENTS.map((e) => [e.id, e.label]));

function formatWhen(iso: string, now: string): string {
	const d = dayjs(iso);
	const ref = dayjs(now);
	if (d.isSame(ref, "day")) return `Today, ${d.format("HH:mm")}`;
	if (d.isSame(ref.subtract(1, "day"), "day")) return `Yesterday, ${d.format("HH:mm")}`;
	return d.format("D MMM YYYY, HH:mm");
}

export default function NotificationsFeed({
	initialItems,
	now,
}: {
	initialItems: AppNotification[];
	now: string;
}) {
	const router = useRouter();
	const [prevInitial, setPrevInitial] = useState(initialItems);
	const [items, setItems] = useState(initialItems);
	if (initialItems !== prevInitial) {
		setPrevInitial(initialItems);
		setItems(initialItems);
	}
	const [filter, setFilter] = useState<Filter>("all");
	const [busy, startTransition] = useTransition();

	const unreadCount = items.filter((n) => !n.readAt).length;
	const visible = filter === "unread" ? items.filter((n) => !n.readAt) : items;

	const markRead = (id: string) => {
		const readAt = dayjs().toISOString();
		setItems((prev) => prev.map((n) => (n.id === id ? { ...n, readAt } : n)));
		startTransition(async () => {
			const res = await markNotificationReadAction(id);
			if (!res.ok) {
				toast.error(res.message);
				setItems(initialItems);
				router.refresh();
				return;
			}
			router.refresh();
		});
	};

	const markAllRead = () => {
		const readAt = dayjs().toISOString();
		setItems((prev) => prev.map((n) => (n.readAt ? n : { ...n, readAt })));
		startTransition(async () => {
			const res = await markAllNotificationsReadAction();
			if (!res.ok) {
				toast.error(res.message);
				setItems(initialItems);
				router.refresh();
				return;
			}
			toast.success("All notifications marked as read.");
			router.refresh();
		});
	};

	const remove = (id: string) => {
		setItems((prev) => prev.filter((n) => n.id !== id));
		startTransition(async () => {
			const res = await deleteNotificationAction(id);
			if (!res.ok) {
				toast.error(res.message);
				setItems(initialItems);
				router.refresh();
				return;
			}
			router.refresh();
		});
	};

	return (
		<PageWrapper>
			<PageTitle
				pageTitle="Notifications"
				pageDescription="Alerts and updates that need your attention."
				badge={
					unreadCount > 0
						? { label: `${unreadCount} unread`, variant: "info" }
						: undefined
				}
				actions={
					<>
						<Button disabled={unreadCount === 0 || busy} onClick={markAllRead}>
							<CheckCheck aria-hidden="true" />
							Mark all as read
						</Button>
						<LinkButton
							href="/settings/notifications"
							variant="ghost"
							icon
							aria-label="Notification settings"
							title="Notification settings"
						>
							<Settings />
						</LinkButton>
					</>
				}
			/>

			<div className="flex flex-wrap items-center justify-between gap-3">
				<SegmentedControl<Filter>
					label="Filter notifications"
					value={filter}
					onChange={setFilter}
					options={[
						{ value: "all", label: `All (${items.length})` },
						{ value: "unread", label: `Unread (${unreadCount})` },
					]}
				/>
				<Link
					href="/settings/notifications"
					className="text-small text-fg-secondary hover:text-fg"
				>
					Choose which alerts reach you →
				</Link>
			</div>

			<Card flush className="overflow-hidden">
				{visible.length === 0 ? (
					<div className="p-8">
						<TableState
							kind="empty"
							compact
							title={
								filter === "unread"
									? "You're all caught up"
									: "No notifications yet"
							}
							description={
								filter === "unread"
									? "No unread alerts right now."
									: "Updates about your quotes, deposits, cost requests and client birthdays show up here."
							}
						/>
					</div>
				) : (
					<ul className="divide-y divide-line">
						{visible.map((item) => {
							const unread = !item.readAt;
							const eventLabel = EVENT_LABELS.get(item.eventId);
							return (
								<li
									key={item.id}
									className={`flex flex-wrap items-start gap-4 px-5 py-4 transition-colors ${
										unread ? "bg-accent-subtle/35" : ""
									}`}
								>
									<span
										aria-hidden="true"
										className={`mt-2 size-2 shrink-0 rounded-full ${
											unread ? "bg-accent" : "bg-transparent"
										}`}
									/>
									<div className="flex min-w-0 flex-1 flex-col gap-1">
										<div className="flex flex-wrap items-center gap-2">
											{item.href ? (
												<Link
													href={item.href}
													onClick={() => {
														if (unread) markRead(item.id);
													}}
													className="font-bold text-fg no-underline hover:underline"
												>
													{item.title}
												</Link>
											) : (
												<strong className="text-fg">{item.title}</strong>
											)}
											{unread && <Badge variant="info">New</Badge>}
										</div>
										{item.body && (
											<p className="text-body text-fg-secondary">
												{item.body}
											</p>
										)}
										<span className="text-small text-fg-tertiary">
											{formatWhen(item.createdAt, now)}
											{eventLabel ? ` · ${eventLabel}` : ""}
										</span>
									</div>
									<div className="flex shrink-0 items-center gap-1">
										{unread && (
											<IconButton
												aria-label={`Mark "${item.title}" as read`}
												title="Mark as read"
												disabled={busy}
												onClick={() => markRead(item.id)}
											>
												<Check aria-hidden="true" />
											</IconButton>
										)}
										<IconButton
											danger
											aria-label={`Dismiss "${item.title}"`}
											title="Dismiss"
											disabled={busy}
											onClick={() => remove(item.id)}
										>
											<Trash2 aria-hidden="true" />
										</IconButton>
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</Card>
		</PageWrapper>
	);
}
