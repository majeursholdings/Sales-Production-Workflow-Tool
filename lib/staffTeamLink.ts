import type { TeamRole } from "@/lib/roles";
import type { StaffTeam } from "@/lib/staff";

export type StaffAccountStatus = "active" | "invited" | "locked" | "removed";

const STAFF_ROLE_TO_TEAM_ROLE: Record<string, TeamRole> = {
	"Managing Director": "md",
	"General Manager": "gm",
	Accountant: "accounting",
	"Procurement lead": "procurement",
	"Customer care": "customer_care",
	Sales: "sales",
	"Production lead": "production",
	Carpenter: "production_team",
	Upholsterer: "production_team",
	Finisher: "production_team",
	"Metal worker": "production_team",
	"Workshop assistant": "production_team",
};

const TEAM_ROLE_TO_STAFF: Record<TeamRole, { team: StaffTeam; role: string }> = {
	md: { team: "Non-production", role: "Managing Director" },
	gm: { team: "Non-production", role: "General Manager" },
	accounting: { team: "Non-production", role: "Accountant" },
	procurement: { team: "Non-production", role: "Procurement lead" },
	production: { team: "Production", role: "Production lead" },
	production_team: { team: "Production", role: "Carpenter" },
	sales: { team: "Non-production", role: "Sales" },
	customer_care: { team: "Non-production", role: "Customer care" },
};

/** Suggests the most fitting app role when inviting a staff member from /staff. */
export function suggestAppRoleForStaff(staffRole: string, team: StaffTeam): TeamRole {
	if (STAFF_ROLE_TO_TEAM_ROLE[staffRole]) return STAFF_ROLE_TO_TEAM_ROLE[staffRole];
	return team === "Production" ? "production_team" : "customer_care";
}

/** Suggests the payroll team & role when adding a new user to /staff from /team. */
export function suggestStaffForAppRole(teamRole: TeamRole): { team: StaffTeam; role: string } {
	return TEAM_ROLE_TO_STAFF[teamRole];
}
