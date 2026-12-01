import PageWrapper from "@/components/layout/pageWrapper";
import StaffPageContent from "@/components/staff/staffPageContent";
import type { StaffMember } from "@/lib/staff";

export default function StaffPage({
	staff,
	defaultHours,
	currentUserId,
	canInviteUsers,
}: {
	staff: StaffMember[];
	defaultHours: number;
	currentUserId: string;
	canInviteUsers: boolean;
}) {
	return (
		<PageWrapper>
			<StaffPageContent
				initialStaff={staff}
				defaultHours={defaultHours}
				currentUserId={currentUserId}
				canInviteUsers={canInviteUsers}
			/>
		</PageWrapper>
	);
}
