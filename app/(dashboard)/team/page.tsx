import type { Metadata } from "next";
import TeamPageView from "@/components/pages/team";
import { requireOwner } from "@/lib/session";
import { getRolePermissionMatrix, getTeamMembers } from "@/lib/team";
import { hasAdminClient } from "@/utils/supabase/admin";

export const metadata: Metadata = { title: "Team & access" };

export default async function TeamPage() {
	const [user, members, roleMatrix] = await Promise.all([
		requireOwner(),
		getTeamMembers(),
		getRolePermissionMatrix(),
	]);
	return (
		<TeamPageView
			members={members}
			roleMatrix={roleMatrix}
			currentUserId={user.id}
			canCreateUsers={hasAdminClient()}
		/>
	);
}
