import type { Metadata } from "next";
import DashboardPage from "@/components/pages/dashboard";
import { getDashboard } from "@/lib/dashboard";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = {
	title: "Dashboard",
};

export default async function HomePage() {
	const user = await getCurrentUser();
	const data = await getDashboard(user);
	const firstName = user.name.trim().split(/\s+/)[0] || "there";
	return <DashboardPage greeting={`Welcome back, ${firstName}`} data={data} />;
}
