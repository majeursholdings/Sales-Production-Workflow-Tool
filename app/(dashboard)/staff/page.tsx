import type { Metadata } from "next";
import StaffPageView from "@/components/pages/staff";
import { getDefaultStaffHours } from "@/lib/data/costRates";
import { getStaff } from "@/lib/data/staff";
import { isOwnerAppRole } from "@/lib/roles";
import { requireRouteAccess } from "@/lib/session";
import { hasAdminClient } from "@/utils/supabase/admin";

export const metadata: Metadata = { title: "Staff" };

export default async function StaffPage() {
	const user = await requireRouteAccess("/staff");
	const [staff, defaultHours] = await Promise.all([getStaff(), getDefaultStaffHours()]);
	return (
		<StaffPageView
			staff={staff}
			defaultHours={defaultHours}
			currentUserId={user.id}
			canInviteUsers={isOwnerAppRole(user.roleKey) && hasAdminClient()}
		/>
	);
}
