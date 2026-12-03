"use client";

import { useRef, useState } from "react";
import { Move, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/common/buttons";

const VIEWPORT = 240;
const OUTPUT_SIZE = 256;
const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function clampOffset(
	offset: { x: number; y: number },
	natural: { width: number; height: number } | null,
	zoom: number,
) {
	if (!natural) return { x: 0, y: 0 };
	const baseScale = VIEWPORT / Math.min(natural.width, natural.height);
	const scale = baseScale * zoom;
	const maxX = Math.max(0, (natural.width * scale - VIEWPORT) / 2);
	const maxY = Math.max(0, (natural.height * scale - VIEWPORT) / 2);
	return { x: clamp(offset.x, -maxX, maxX), y: clamp(offset.y, -maxY, maxY) };
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number) {
	return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
}

/**
 * Interactive 1:1 square image cropper for small avatars.
 * Drag to reposition, adjust zoom, and export a crisp 256×256 square file via Canvas.
 */
export default function AvatarCropper({
	imageUrl,
	saving,
	onChooseAnother,
	onCancel,
	onConfirm,
}: {
	imageUrl: string;
	saving: boolean;
	onChooseAnother: () => void;
	onCancel: () => void;
	onConfirm: (croppedFile: File) => void;
}) {
	const imgRef = useRef<HTMLImageElement | null>(null);
	const dragRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		originX: number;
		originY: number;
	} | null>(null);

	const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
	const [zoom, setZoom] = useState(1);
	const [offset, setOffset] = useState({ x: 0, y: 0 });
	const [exporting, setExporting] = useState(false);

	const baseScale = natural ? VIEWPORT / Math.min(natural.width, natural.height) : 1;
	const scale = baseScale * zoom;
	const displayW = natural ? natural.width * scale : VIEWPORT;
	const displayH = natural ? natural.height * scale : VIEWPORT;
	const clamped = clampOffset(offset, natural, zoom);
	const left = (VIEWPORT - displayW) / 2 + clamped.x;
	const top = (VIEWPORT - displayH) / 2 + clamped.y;

	const updateZoom = (nextZoom: number) => {
		const z = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
		setZoom(z);
		setOffset((prev) => clampOffset(prev, natural, z));
	};

	const handleCropAndSave = async () => {
		const img = imgRef.current;
		if (!img || !natural || exporting || saving) return;

		setExporting(true);
		try {
			const canvas = document.createElement("canvas");
			canvas.width = OUTPUT_SIZE;
			canvas.height = OUTPUT_SIZE;
			const ctx = canvas.getContext("2d");
			if (!ctx) return;

			ctx.imageSmoothingEnabled = true;
			ctx.imageSmoothingQuality = "high";

			const srcX = -left / scale;
			const srcY = -top / scale;
			const srcSize = VIEWPORT / scale;

			ctx.drawImage(img, srcX, srcY, srcSize, srcSize, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE);

			const blob =
				(await canvasToBlob(canvas, "image/webp", 0.9)) ??
				(await canvasToBlob(canvas, "image/png", 1));
			if (!blob) return;

			const ext = blob.type === "image/webp" ? "webp" : "png";
			onConfirm(new File([blob], `avatar.${ext}`, { type: blob.type }));
		} finally {
			setExporting(false);
		}
	};

	const busy = saving || exporting;

	return (
		<div className="flex flex-col gap-4 rounded-md border border-line bg-subtle p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="flex items-center gap-1.5 text-small font-bold text-fg">
					<Move className="size-4 text-fg-secondary" aria-hidden="true" />
					Drag to position your photo inside the square
				</span>
				<span className="text-small text-fg-tertiary">Saved as 256 × 256 square</span>
			</div>

			<div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
				<div
					role="application"
					aria-label="Square photo crop area"
					onPointerDown={(e) => {
						if (!natural || busy) return;
						e.currentTarget.setPointerCapture(e.pointerId);
						dragRef.current = {
							pointerId: e.pointerId,
							startX: e.clientX,
							startY: e.clientY,
							originX: clamped.x,
							originY: clamped.y,
						};
					}}
					onPointerMove={(e) => {
						const drag = dragRef.current;
						if (!drag || drag.pointerId !== e.pointerId) return;
						const next = {
							x: drag.originX + (e.clientX - drag.startX),
							y: drag.originY + (e.clientY - drag.startY),
						};
						setOffset(clampOffset(next, natural, zoom));
					}}
					onPointerUp={(e) => {
						if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
					}}
					onPointerCancel={(e) => {
						if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
					}}
					style={{ width: VIEWPORT, height: VIEWPORT }}
					className="relative shrink-0 cursor-grab touch-none overflow-hidden rounded-md border border-line-control bg-surface select-none active:cursor-grabbing"
				>
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img
						ref={imgRef}
						src={imageUrl}
						alt="Photo to crop"
						draggable={false}
						onLoad={(e) => {
							const img = e.currentTarget;
							setNatural({ width: img.naturalWidth, height: img.naturalHeight });
							setZoom(1);
							setOffset({ x: 0, y: 0 });
						}}
						style={
							natural
								? {
										position: "absolute",
										left,
										top,
										width: displayW,
										height: displayH,
										maxWidth: "none",
									}
								: undefined
						}
						className={natural ? "pointer-events-none select-none" : "opacity-0"}
					/>
					{/* Circular avatar framing guide inside the square crop */}
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_999px_rgba(0,0,0,0.35)] ring-2 ring-white/80"
					/>
				</div>

				<div className="flex min-w-0 flex-1 flex-col gap-4 self-stretch">
					<div className="flex flex-col gap-2">
						<div className="flex items-center justify-between text-small">
							<label htmlFor="avatar-crop-zoom" className="font-bold text-fg">
								Zoom
							</label>
							<span className="text-fg-tertiary tabular">{zoom.toFixed(1)}×</span>
						</div>
						<div className="flex items-center gap-2">
							<button
								type="button"
								aria-label="Zoom out"
								disabled={busy || zoom <= MIN_ZOOM}
								onClick={() => updateZoom(zoom - 0.2)}
								className="grid size-8 cursor-pointer place-items-center rounded-md border border-line-control bg-surface text-fg-secondary hover:bg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
							>
								<ZoomOut className="size-4" aria-hidden="true" />
							</button>
							<input
								id="avatar-crop-zoom"
								type="range"
								min={MIN_ZOOM}
								max={MAX_ZOOM}
								step={0.05}
								value={zoom}
								disabled={busy || !natural}
								onChange={(e) => updateZoom(Number(e.target.value))}
								className="flex-1 accent-accent"
							/>
							<button
								type="button"
								aria-label="Zoom in"
								disabled={busy || zoom >= MAX_ZOOM}
								onClick={() => updateZoom(zoom + 0.2)}
								className="grid size-8 cursor-pointer place-items-center rounded-md border border-line-control bg-surface text-fg-secondary hover:bg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
							>
								<ZoomIn className="size-4" aria-hidden="true" />
							</button>
						</div>
						<p className="text-small text-fg-tertiary">
							The circle shows how your photo frames in the sidebar and activity rows.
						</p>
					</div>

					<div className="mt-auto flex flex-wrap items-center justify-end gap-2">
						<Button size="sm" variant="ghost" disabled={busy} onClick={onChooseAnother}>
							Choose different photo
						</Button>
						<Button size="sm" disabled={busy} onClick={onCancel}>
							Cancel
						</Button>
						<Button
							size="sm"
							variant="primary"
							disabled={busy || !natural}
							onClick={handleCropAndSave}
						>
							{saving ? "Saving…" : exporting ? "Cropping…" : "Save photo"}
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}
