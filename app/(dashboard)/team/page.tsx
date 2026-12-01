import type { Metadata } from "next";
import TeamPageView from "@/components/pages/team";
import { getDefaultStaffHours } from "@/lib/data/costRates";
import { requireOwner } from "@/lib/session";
import { getRolePermissionMatrix, getTeamMembers } from "@/lib/team";
import { hasAdminClient } from "@/utils/supabase/admin";

export const metadata: Metadata = { title: "Team & access" };

export default async function TeamPage() {
	const [user, members, roleMatrix, defaultHours] = await Promise.all([
		requireOwner(),
		getTeamMembers(),
		getRolePermissionMatrix(),
		getDefaultStaffHours(),
	]);
	return (
		<TeamPageView
			members={members}
			roleMatrix={roleMatrix}
			defaultHours={defaultHours}
			currentUserId={user.id}
			canCreateUsers={hasAdminClient()}
		/>
	);
}
