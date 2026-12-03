import type { TeamRole } from "@/lib/roles";
import type { StaffAccountStatus } from "@/lib/staffTeamLink";

export type StaffTeam = "Production" | "Non-production";

export type StaffMember = {
	id: string;
	/** First name and surname written out. */
	name: string;
	title: string;
	firstName: string;
	surname: string;
	/** Their role, e.g. "Carpenter". */
	role: string;
	team: StaffTeam;
	phone: string;
	email: string;
	/** Hourly rate in naira: pay plus pension and allowances. */
	rate: number;
	hoursPerMonth: number;
	notes: string;
	/** Linked app account (auth.users / profiles), or null for payroll-only staff. */
	userId: string | null;
	/** Live status of the linked app account, or null when payroll-only. */
	accountStatus: StaffAccountStatus | null;
	/** App role assigned in Team & access, or null when payroll-only. */
	/** The linked account's role as shown: MD, GM or another role. */
	accountRole: TeamRole | null;
};

export const PRODUCTION_ROLES = [
	"Carpenter",
	"Upholsterer",
	"Finisher",
	"Metal worker",
	"Workshop assistant",
	"Production lead",
];
export const NON_PRODUCTION_ROLES = [
	"Managing Director",
	"General Manager",
	"Accountant",
	"Procurement lead",
	"Customer care",
	"Sales",
	"Facility officer",
	"Security",
	"Driver",
];

export const DEFAULT_HOURS = 160;
export const monthlyCost = (p: Pick<StaffMember, "rate" | "hoursPerMonth">) =>
	p.rate * p.hoursPerMonth;
