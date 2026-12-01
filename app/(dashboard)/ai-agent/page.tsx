import type { Metadata } from "next";
import AiAgentPageView from "@/components/pages/aiAgent";
import type { AgentHubTab } from "@/lib/aiAgentHub";
import { getAiAgentHubData } from "@/lib/data/aiAgentHub";
import { requireRouteAccess } from "@/lib/session";

export const metadata: Metadata = { title: "AI agent" };

const TABS: readonly AgentHubTab[] = ["performance", "history", "assets"];

export default async function AiAgentPage({
	searchParams,
}: {
	searchParams: Promise<{ tab?: string }>;
}) {
	await requireRouteAccess("/ai-agent");
	const [{ tab }, data] = await Promise.all([searchParams, getAiAgentHubData()]);
	const initialTab = TABS.includes(tab as AgentHubTab) ? (tab as AgentHubTab) : "performance";
	return <AiAgentPageView data={data} initialTab={initialTab} />;
}
