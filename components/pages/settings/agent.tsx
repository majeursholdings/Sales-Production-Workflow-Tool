import dayjs from "dayjs";
import { ArrowUpRight, Bot } from "lucide-react";
import { LinkButton } from "@/components/common/buttons";
import { Card } from "@/components/common/card";
import AgentPanel from "@/components/settings/company/agentPanel";
import AiProviderPanel from "@/components/settings/company/aiProviderPanel";
import { currentSession } from "@/lib/currentSession";
import { getAiSettingsView } from "@/lib/data/aiSettings";
import { getCompanySettings } from "@/lib/data/companySettings";
import { hasPermission } from "@/lib/roles";
import { getCurrentUser } from "@/lib/session";

export default async function SettingsAgentPage() {
	const [user, settings, ai, session] = await Promise.all([
		getCurrentUser(),
		getCompanySettings(),
		getAiSettingsView(),
		currentSession(),
	]);
	const canEdit = hasPermission(user.roleKey, "settings.company");
	return (
		<>
			{canEdit && (
				<Card className="flex-row flex-wrap items-center justify-between gap-4 bg-page">
					<div className="flex min-w-0 flex-1 items-start gap-3">
						<span
							aria-hidden="true"
							className="grid size-10 shrink-0 place-items-center rounded-md border border-line bg-surface text-accent-fg"
						>
							<Bot className="size-5" />
						</span>
						<div className="flex min-w-0 flex-col gap-0.5">
							<h2 className="text-h3">Result history, assets &amp; performance</h2>
							<p className="text-small text-fg-secondary">
								Review every parts-agent run, uploaded custom-design photos, model
								speed, token usage and procurement outcomes in one place.
							</p>
						</div>
					</div>
					<LinkButton href="/ai-agent" variant="primary" size="sm">
						Open AI agent hub
						<ArrowUpRight aria-hidden="true" className="size-4" />
					</LinkButton>
				</Card>
			)}
			<AiProviderPanel
				view={ai}
				canEdit={canEdit}
				hasApp={session?.hasApp ?? false}
				hasEmail={session?.hasEmail ?? false}
			/>
			<AgentPanel
				settings={settings}
				canEdit={canEdit}
				now={dayjs().format("YYYY-MM-DDTHH:mm:ss")}
			/>
		</>
	);
}
