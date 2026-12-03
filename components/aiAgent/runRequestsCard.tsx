"use client";

import { useState, useTransition } from "react";
import dayjs from "dayjs";
import { toast } from "sonner";
import { decideAgentRunRequestAction } from "@/app/(dashboard)/ai-agent/actions";
import { Badge } from "@/components/common/badge";
import { Button } from "@/components/common/buttons";
import { Card, CardHeader, CardTitle } from "@/components/common/card";
import type { AgentRunRequest } from "@/lib/aiAgentHub";

/** Requests for more AI agent runs today, for the MD or GM to approve or decline. */
export default function RunRequestsCard({
	requests,
	today,
}: {
	requests: AgentRunRequest[];
	/** The server's Lagos date (YYYY-MM-DD), so older requests can be marked as past. */
	today: string;
}) {
	const [decided, setDecided] = useState<Set<string>>(() => new Set());
	const [busyId, setBusyId] = useState<string | null>(null);
	const [, startDecision] = useTransition();

	const open = requests.filter((r) => !decided.has(r.id));
	if (open.length === 0) return null;

	const decide = (request: AgentRunRequest, approve: boolean) => {
		setBusyId(request.id);
		startDecision(async () => {
			const result = await decideAgentRunRequestAction(request.id, approve);
			setBusyId(null);
			if (!result.ok) {
				toast.error(result.message);
				return;
			}
			setDecided((prev) => new Set(prev).add(request.id));
			toast.success(
				approve
					? `${request.userName} has ${request.extraRuns} more runs today.`
					: `Declined ${request.userName}'s request.`,
			);
		});
	};

	return (
		<Card flush aria-label="Requests for more AI agent runs">
			<CardHeader>
				<CardTitle>Requests for more runs</CardTitle>
				<Badge variant="warning">{open.length}</Badge>
			</CardHeader>
			<ul className="divide-y divide-line">
				{open.map((request) => {
					const past = request.day !== today;
					return (
						<li
							key={request.id}
							className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3"
						>
							<div className="flex min-w-0 flex-[1_1_280px] flex-col gap-0.5">
								<p className="text-body font-semibold text-fg">
									{request.userName || "Someone"} asks for {request.extraRuns}{" "}
									more runs
									{past ? ` on ${dayjs(request.day).format("D MMM")}` : " today"}
								</p>
								<p className="text-small text-fg-secondary">
									{request.note ? `"${request.note}" · ` : ""}
									Asked {dayjs(request.requestedAt).format("D MMM, HH:mm")}
									{past
										? " · that day has passed, so approving adds nothing"
										: ""}
								</p>
							</div>
							<div className="flex gap-2">
								<Button
									size="sm"
									disabled={busyId !== null}
									onClick={() => decide(request, false)}
								>
									Decline
								</Button>
								<Button
									size="sm"
									variant="primary"
									disabled={busyId !== null || past}
									onClick={() => decide(request, true)}
								>
									Approve {request.extraRuns} runs
								</Button>
							</div>
						</li>
					);
				})}
			</ul>
		</Card>
	);
}
