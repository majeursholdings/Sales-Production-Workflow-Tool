"use client";

import { useCallback, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Camera, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/common/buttons";
import { Avatar, Card } from "@/components/common/card";
import { ConfirmDialog } from "@/components/common/modal";
import MainForm from "@/components/forms";
import { nameFieldConfigs, nameRow } from "@/components/forms/nameFields";
import type { FormFieldConfig } from "@/components/forms/types";
import { cn } from "@/lib/cn";
import { saveProfileAvatarAction, updateProfile } from "@/lib/profileActions";
import AvatarCropper from "./avatarCropper";

type ProfileValues = {
	title: string;
	firstName: string;
	surname: string;
	phone: string;
	email: string;
	role: string;
	emailSignature: string;
};

const AVATAR_INPUT_ACCEPT = "image/png, image/jpeg, image/webp, image/gif, image/avif";
const SOURCE_MAX_BYTES = 10 * 1024 * 1024;

const initialsOf = (name: string) =>
	name
		.split(/\s+/)
		.map((word) => word[0])
		.join("")
		.slice(0, 2)
		.toUpperCase();

export default function ProfileForm({
	initialName,
	initialTitle,
	initialFirstName,
	initialSurname,
	email,
	initialPhone,
	roleLabel,
	initialAvatarUrl,
	initialSignature,
}: {
	/** Written out, for the header. */
	initialName: string;
	initialTitle: string;
	initialFirstName: string;
	initialSurname: string;
	email: string;
	initialPhone: string;
	roleLabel: string;
	initialAvatarUrl: string;
	initialSignature: string;
}) {
	const router = useRouter();
	const [savingProfile, setSavingProfile] = useState(false);

	// Standalone profile photo state
	const photoInputId = useId();
	const [savedAvatarUrl, setSavedAvatarUrl] = useState(initialAvatarUrl);
	const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
	const [changingPhoto, setChangingPhoto] = useState(false);
	const [savingPhoto, setSavingPhoto] = useState(false);
	const [confirmingRemove, setConfirmingRemove] = useState(false);
	const [photoError, setPhotoError] = useState<string | null>(null);
	const [isDraggingPhoto, setIsDraggingPhoto] = useState(false);

	// Track active object URL so replacements and unmount release it without useEffect.
	const cropSourceRef = useRef<string | null>(null);
	const updateCropSource = (nextUrl: string | null) => {
		if (cropSourceRef.current) URL.revokeObjectURL(cropSourceRef.current);
		cropSourceRef.current = nextUrl;
		setCropSourceUrl(nextUrl);
	};
	const releaseCropSourceOnUnmount = useCallback(
		() => () => {
			if (cropSourceRef.current) {
				URL.revokeObjectURL(cropSourceRef.current);
				cropSourceRef.current = null;
			}
		},
		[],
	);

	const pickPhotoFile = (file: File | undefined) => {
		if (!file) return;
		if (!file.type.startsWith("image/")) {
			setPhotoError("Choose an image file (PNG, JPEG, WebP, GIF or AVIF).");
			return;
		}
		if (file.size > SOURCE_MAX_BYTES) {
			setPhotoError("Choose an image smaller than 10 MB.");
			return;
		}
		setPhotoError(null);
		updateCropSource(URL.createObjectURL(file));
	};

	const saveCroppedPhoto = async (croppedFile: File) => {
		setSavingPhoto(true);
		const data = new FormData();
		data.set("avatarFile", croppedFile);
		const result = await saveProfileAvatarAction(data);
		setSavingPhoto(false);

		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setSavedAvatarUrl(result.avatarUrl);
		updateCropSource(null);
		setChangingPhoto(false);
		setPhotoError(null);
		toast.success("Your profile photo is saved.");
		router.refresh();
	};

	const removeSavedPhoto = async () => {
		setConfirmingRemove(false);
		setSavingPhoto(true);
		const data = new FormData();
		data.set("avatar", "remove");
		const result = await saveProfileAvatarAction(data);
		setSavingPhoto(false);

		if (!result.ok) {
			toast.error(result.message);
			return;
		}
		setSavedAvatarUrl("");
		updateCropSource(null);
		setChangingPhoto(false);
		setPhotoError(null);
		toast.success("Profile photo removed.");
		router.refresh();
	};

	const cancelPhotoChange = () => {
		updateCropSource(null);
		setChangingPhoto(false);
		setPhotoError(null);
	};

	const fields: FormFieldConfig[] = [
		...nameFieldConfigs({
			defaults: {
				title: initialTitle,
				firstName: initialFirstName,
				surname: initialSurname,
			},
			description: "Shown on quotes, invoices and notes you create.",
		}),
		{
			name: "phone",
			type: "tel",
			label: "Phone",
			placeholder: "+234 803 000 0000",
			defaultValue: initialPhone,
			description: "Clients see this on quotes you prepare.",
		},
		{
			name: "email",
			type: "email",
			label: "Work email",
			defaultValue: email,
			disabled: true,
			description: "Only the MD or GM can change this.",
		},
		{
			name: "role",
			type: "text",
			label: "Role",
			defaultValue: roleLabel,
			disabled: true,
			description: "Set in Team & access.",
		},
		{
			name: "emailSignature",
			type: "textarea",
			label: "Email signature",
			rows: 4,
			defaultValue: initialSignature,
			description: "Added to quotes, invoices and follow-ups you send.",
		},
	];

	const onSubmit = async (values: ProfileValues) => {
		setSavingProfile(true);
		const result = await updateProfile({
			title: values.title ?? "",
			firstName: values.firstName,
			surname: values.surname,
			phone: values.phone,
			emailSignature: values.emailSignature,
		});

		setSavingProfile(false);

		if (!result.ok) {
			toast.error(result.message);
			return;
		}

		toast.success("Your profile is saved.");
		router.refresh();
	};

	const initials = initialsOf(initialName);

	return (
		<>
			<Card className="gap-4" aria-labelledby="profile-photo-title">
				<div className="flex flex-col gap-0.5">
					<h2 id="profile-photo-title">Profile photo</h2>
					<p className="text-small text-fg-secondary">
						Shown as your avatar in the sidebar and across the workspace. Cropped to a
						square so it stays sharp at small sizes.
					</p>
				</div>

				<div ref={releaseCropSourceOnUnmount} className="flex flex-col gap-4">
					<div className="flex flex-wrap items-center gap-4">
						<Avatar
							src={savedAvatarUrl || undefined}
							alt={initialName}
							initials={initials}
							className="size-16 bg-accent-subtle text-lg font-bold text-accent-fg"
						/>
						<div className="flex min-w-0 flex-1 flex-col">
							<strong className="text-body text-fg">{initialName}</strong>
							<span className="text-small text-fg-tertiary">
								{roleLabel} · {email}
							</span>
						</div>
						{savedAvatarUrl && !changingPhoto && !cropSourceUrl && (
							<div className="flex flex-wrap items-center gap-2">
								<Button
									size="sm"
									disabled={savingPhoto}
									onClick={() => {
										setPhotoError(null);
										setChangingPhoto(true);
									}}
								>
									<Upload aria-hidden="true" />
									Change photo
								</Button>
								<Button
									size="sm"
									variant="danger"
									disabled={savingPhoto}
									onClick={() => setConfirmingRemove(true)}
								>
									<Trash2 aria-hidden="true" />
									Remove
								</Button>
							</div>
						)}
					</div>

					{cropSourceUrl ? (
						<AvatarCropper
							key={cropSourceUrl}
							imageUrl={cropSourceUrl}
							saving={savingPhoto}
							onChooseAnother={() => updateCropSource(null)}
							onCancel={cancelPhotoChange}
							onConfirm={saveCroppedPhoto}
						/>
					) : (
						(!savedAvatarUrl || changingPhoto) && (
							<div className="flex flex-col gap-3">
								<label
									htmlFor={photoInputId}
									onDragOver={(e) => {
										e.preventDefault();
										setIsDraggingPhoto(true);
									}}
									onDragLeave={(e) => {
										e.preventDefault();
										setIsDraggingPhoto(false);
									}}
									onDrop={(e) => {
										e.preventDefault();
										setIsDraggingPhoto(false);
										pickPhotoFile(e.dataTransfer.files?.[0]);
									}}
									className={cn(
										"group flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed p-5 transition-colors",
										"has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus",
										isDraggingPhoto && "border-focus bg-accent-subtle",
										photoError
											? "border-danger-line bg-danger-subtle"
											: "border-line-control bg-surface hover:bg-subtle",
									)}
								>
									<Camera
										className="size-5 text-fg-tertiary"
										aria-hidden="true"
									/>
									<div className="text-center">
										<span
											className={cn(
												"text-body font-bold",
												photoError
													? "text-danger-fg"
													: "text-accent-fg group-hover:underline",
											)}
										>
											Click to choose a photo
										</span>
										<span className="text-body text-fg-secondary">
											{" "}
											or drag and drop
										</span>
									</div>
									<span className="text-center text-small text-fg-tertiary">
										PNG, JPEG or WebP — you&apos;ll crop it to a square before
										saving.
									</span>
									<input
										id={photoInputId}
										type="file"
										accept={AVATAR_INPUT_ACCEPT}
										className="sr-only"
										onChange={(e) => {
											pickPhotoFile(e.target.files?.[0]);
											e.target.value = "";
										}}
									/>
								</label>

								{photoError && (
									<span
										role="alert"
										className="flex items-center gap-1 text-small text-danger-fg"
									>
										<AlertCircle
											className="size-3.5 shrink-0"
											aria-hidden="true"
										/>
										{photoError}
									</span>
								)}

								{changingPhoto && (
									<div className="flex justify-end">
										<Button
											size="sm"
											disabled={savingPhoto}
											onClick={cancelPhotoChange}
										>
											Cancel
										</Button>
									</div>
								)}
							</div>
						)
					)}
				</div>

				{confirmingRemove && (
					<ConfirmDialog
						title="Remove your profile photo?"
						confirmLabel="Remove photo"
						onConfirm={removeSavedPhoto}
						onCancel={() => setConfirmingRemove(false)}
					>
						Your initials ({initials}) will be shown as your avatar instead.
					</ConfirmDialog>
				)}
			</Card>

			<Card className="gap-5" aria-labelledby="profile-title">
				<h2 id="profile-title">Profile details</h2>

				<MainForm<ProfileValues>
					fields={fields}
					rowPairs={[nameRow(), ["phone", "email"]]}
					onSubmit={onSubmit}
					submitLabel="Save profile"
					isLoading={savingProfile}
					hideRequiredMarks
					requireValidToSubmit={false}
				/>
			</Card>
		</>
	);
}
