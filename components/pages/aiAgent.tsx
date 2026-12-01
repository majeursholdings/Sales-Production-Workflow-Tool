import AiAgentPageContent from "@/components/aiAgent/aiAgentPageContent";
import PageWrapper from "@/components/layout/pageWrapper";
import type { AgentHubData, AgentHubTab } from "@/lib/aiAgentHub";

export default function AiAgentPageView({
	data,
	initialTab,
}: {
	data: AgentHubData;
	initialTab?: AgentHubTab;
}) {
	return (
		<PageWrapper>
			<AiAgentPageContent data={data} initialTab={initialTab} />
		</PageWrapper>
	);
}
