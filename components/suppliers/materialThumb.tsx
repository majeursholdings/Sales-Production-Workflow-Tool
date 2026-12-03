import {
	Armchair,
	Package,
	PaintBucket,
	Sofa,
	TreePine,
	Wrench,
	type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";

/** Icon by the SKU's category prefix (TMB-, UPH-, …). */
const ICONS: Record<string, LucideIcon> = {
	TMB: TreePine,
	UPH: Sofa,
	SEA: Armchair,
	HDW: Wrench,
	FIN: PaintBucket,
};

/** Material thumbnail: renders the part's real photo when available, or its category icon. */
export default function MaterialThumb({
	sku,
	photoUrl,
	size = "sm",
	label,
}: {
	sku: string;
	photoUrl?: string;
	size?: "sm" | "lg";
	/** Alt text when it stands alone. Leave off beside the material's name. */
	label?: string;
}) {
	const box = size === "lg" ? "size-16" : "size-10";
	if (photoUrl) {
		return (
			// eslint-disable-next-line @next/next/no-img-element -- served from authenticated /api/storage route
			<img
				src={photoUrl}
				alt={label ?? ""}
				aria-hidden={label ? undefined : true}
				className={cn("shrink-0 rounded-md border border-line object-cover", box)}
			/>
		);
	}
	const Icon = ICONS[sku.split("-")[0]] ?? Package;
	return (
		<span
			role={label ? "img" : undefined}
			aria-label={label}
			aria-hidden={label ? undefined : true}
			className={cn(
				"grid shrink-0 place-items-center rounded-md border border-line bg-accent-subtle text-accent-fg",
				size === "lg" ? "size-16 [&_svg]:size-8" : "size-10 [&_svg]:size-5",
			)}
		>
			<Icon />
		</span>
	);
}
