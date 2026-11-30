import dayjs from "dayjs";
import NotificationsFeed from "@/components/notifications/notificationsFeed";
import { getNotifications } from "@/lib/data/notifications";

export default async function NotificationsPage() {
	const items = await getNotifications();
	return <NotificationsFeed initialItems={items} now={dayjs().format("YYYY-MM-DDTHH:mm:ss")} />;
}
