import PageWrapper from "@/components/layout/pageWrapper";
import TeamPageContent from "@/components/team/teamPageContent";
import type { RoleMatrixRow } from "@/lib/rolePermissionMatrix";
import type { TeamMember } from "@/lib/team";

export default function TeamPageView({
	members,
	roleMatrix,
	defaultHours,
	currentUserId,
	canCreateUsers,
}: {
	members: TeamMember[];
	roleMatrix: RoleMatrixRow[];
	defaultHours: number;
	currentUserId: string;
	canCreateUsers: boolean;
}) {
	return (
		<PageWrapper>
			<TeamPageContent
				initialMembers={members}
				roleMatrix={roleMatrix}
				defaultHours={defaultHours}
				currentUserId={currentUserId}
				canCreateUsers={canCreateUsers}
			/>
		</PageWrapper>
	);
}
