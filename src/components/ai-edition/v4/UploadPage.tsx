// BrewTube: the Upload popup the editor's top bar opens, for sending a video to CBPH. A ModalShell,
// like the Export dialog; closing it stops a render or an upload under way.
//
// By default it uploads the video in the editor, edits and all: Upload first renders it through
// the same exporter as Export (uploadExport.ts), then sends that MP4. A file from elsewhere can
// still be picked instead, with the button beside the "Video file" label. The main process does
// the sending (src/lib/cbph/upload.ts).
//
// A failed upload keeps the rendered file and its idempotency key, so "Upload" again resends the
// same video without rendering it twice, and CBPH files it once however many tries it takes.
//
// Kept in its own files, away from upstream OpenScreen's editor code, so upstream updates keep
// merging cleanly.
import { CircleCheck, ExternalLink, FileVideo, Loader2, RefreshCw, Upload } from "lucide-react";
import {
	type ChangeEvent,
	type FormEvent,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import type { CbphUploadResult, CbphVideoInfo } from "@/lib/cbph/upload";
import { buildNativeClipList } from "../ExportDialog";
import { exportErrorMessage } from "../exportError";
import { ModalShell } from "../Modals";
import styles from "./UploadPage.module.css";
import { type UploadTarget, UploadTargetPicker } from "./UploadTargetPicker";
import {
	estimateUploadExport,
	startUploadExport,
	UPLOAD_EXPORT_FPS,
	type UploadExport,
	type UploadExportEstimate,
} from "./uploadExport";

interface UploadPageProps {
	/** The editor's project: its edited video is what gets uploaded by default. */
	document: AxcutDocument | null;
	onClose: () => void;
}

type Source = "editor" | "file";

type Phase =
	| { kind: "idle" }
	| { kind: "exporting"; fraction: number }
	| { kind: "uploading" }
	| { kind: "uploaded"; url: string | null }
	/** `detail`: the technical line under the message (address, status, code). */
	| { kind: "error"; message: string; detail?: string };

/** A video ready to send: the same file and key on every try. */
interface Prepared {
	path: string;
	key: string;
}

function fileNameWithoutExtension(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(0, dot) : name;
}

function formatMegabytes(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSize(bytes: number): string {
	const gb = bytes / (1024 * 1024 * 1024);
	return gb >= 1 ? `${gb.toFixed(2)} GB` : formatMegabytes(bytes);
}

/** 0:42, 12:05, 1:02:09. */
export function formatDuration(seconds: number): string {
	const total = Math.max(0, Math.round(seconds));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = String(total % 60).padStart(2, "0");
	return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The estimate for the editor's video; a project the estimate can't read just shows none. */
function safeEstimate(document: AxcutDocument | null): UploadExportEstimate | null {
	if (!document) return null;
	try {
		return estimateUploadExport(document);
	} catch {
		return null;
	}
}

export function UploadPage({ document, onClose }: UploadPageProps) {
	const t = useScopedT("editor");
	const tc = useScopedT("common");
	const id = useId();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const hasEditorVideo = useMemo(
		() => (document ? buildNativeClipList(document).length > 0 : false),
		[document],
	);
	const [source, setSource] = useState<Source>(hasEditorVideo ? "editor" : "file");
	const [file, setFile] = useState<File | null>(null);
	const [title, setTitle] = useState(document?.project.title ?? "");
	const [description, setDescription] = useState("");
	// The CBPH project and task the upload is filed against; both optional.
	const [target, setTarget] = useState<UploadTarget>({ projectId: null, taskId: null });
	const [phase, setPhase] = useState<Phase>({ kind: "idle" });
	// The editor's video as it will render, worked out from the project before any export.
	const estimate = useMemo(
		() => (hasEditorVideo ? safeEstimate(document) : null),
		[document, hasEditorVideo],
	);
	// The real file's facts: the export once it exists, or the picked file. Read in the main
	// process; `infoFor` drops an answer for a file that is no longer the one on the page.
	const [videoInfo, setVideoInfo] = useState<CbphVideoInfo | null>(null);
	const infoFor = useRef<string | null>(null);
	const job = useRef<UploadExport | null>(null);
	const prepared = useRef<Prepared | null>(null);
	// The upload under way, by key; cleared when it ends or is stopped.
	const sending = useRef<string | null>(null);

	// Closing the popup stops a render or an upload nobody is waiting for.
	useEffect(
		() => () => {
			job.current?.cancel();
			job.current = null;
			if (sending.current) void window.electronAPI?.cbphUpload?.cancel(sending.current);
			sending.current = null;
		},
		[],
	);

	const exporting = phase.kind === "exporting";
	const uploading = phase.kind === "uploading";
	const busy = exporting || uploading;

	const loadVideoInfo = (path: string | null) => {
		infoFor.current = path;
		setVideoInfo(null);
		const api = window.electronAPI?.cbphUpload;
		if (!path || !api) return;
		api
			.describe(path)
			.then((info) => {
				if (infoFor.current === path) setVideoInfo(info);
			})
			.catch(() => undefined);
	};

	const switchSource = (next: Source) => {
		setSource(next);
		prepared.current = null;
		loadVideoInfo(null);
		setPhase({ kind: "idle" });
	};

	const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
		const next = event.target.files?.[0] ?? null;
		setFile(next);
		prepared.current = null;
		loadVideoInfo(next ? window.electronAPI?.getPathForFile?.(next) || null : null);
		setPhase({ kind: "idle" });
		if (next && !title.trim()) setTitle(fileNameWithoutExtension(next.name));
	};

	/** Renders the editor's video; the path, or null when it was stopped or failed (said why). */
	const exportEditorVideo = async (): Promise<string | null> => {
		if (!document) return null;
		setPhase({ kind: "exporting", fraction: 0 });
		const current = startUploadExport(document, (fraction) => {
			if (job.current === current) setPhase({ kind: "exporting", fraction });
		});
		job.current = current;
		try {
			const path = await current.done;
			if (job.current !== current) return null;
			job.current = null;
			if (!path) setPhase({ kind: "idle" });
			return path;
		} catch (error) {
			if (job.current !== current) return null;
			job.current = null;
			const raw = error instanceof Error ? error.message : String(error);
			setPhase({
				kind: "error",
				message:
					raw === "nothing-to-export"
						? t("upload.noEditorVideo")
						: t("upload.exportFailed", { message: exportErrorMessage(raw, t) }),
			});
			return null;
		}
	};

	/** The video to send, rendering it first when it's the editor's and not rendered yet. */
	const prepare = async (): Promise<Prepared | null> => {
		if (prepared.current) return prepared.current;
		let path: string | null = null;
		if (source === "editor") {
			path = await exportEditorVideo();
		} else if (file) {
			path = window.electronAPI?.getPathForFile?.(file) || null;
			if (!path) setPhase({ kind: "error", message: t("upload.unreadable") });
		}
		if (!path) return null;
		prepared.current = { path, key: crypto.randomUUID() };
		if (source === "editor") loadVideoInfo(path);
		return prepared.current;
	};

	const upload = async () => {
		const video = await prepare();
		if (!video) return;
		const api = window.electronAPI?.cbphUpload;
		if (!api) {
			setPhase({ kind: "error", message: t("upload.offline") });
			return;
		}
		setPhase({ kind: "uploading" });
		sending.current = video.key;
		let result: CbphUploadResult;
		try {
			result = await api.upload({
				filePath: video.path,
				name: title.trim(),
				description: description.trim(),
				projectId: target.projectId,
				taskId: target.taskId,
				idempotencyKey: video.key,
			});
		} catch (error) {
			result = {
				ok: false,
				code: "server",
				detail: error instanceof Error ? error.message : String(error),
			};
		}
		if (sending.current !== video.key) return;
		sending.current = null;
		if (result.ok) {
			setPhase({ kind: "uploaded", url: result.url });
		} else if (result.code === "cancelled") {
			setPhase({ kind: "idle" });
		} else {
			setPhase({ kind: "error", message: uploadErrorMessage(result, t), detail: result.detail });
		}
	};

	const cancel = () => {
		job.current?.cancel();
		job.current = null;
		if (sending.current) void window.electronAPI?.cbphUpload?.cancel(sending.current);
		sending.current = null;
		setPhase({ kind: "idle" });
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!busy) void upload();
	};

	const canSubmit =
		!busy && phase.kind !== "uploaded" && (source === "editor" ? hasEditorVideo : file !== null);

	// Switches between the editor's video and a file from disk, at the far right of the field's label.
	const switchButton = hasEditorVideo ? (
		<button
			type="button"
			className={`${styles.secondaryBtn} ${styles.switchBtn}`}
			disabled={busy}
			onClick={() => switchSource(source === "editor" ? "file" : "editor")}
		>
			<RefreshCw size={12} aria-hidden />
			{source === "editor" ? t("upload.useOtherFile") : t("upload.useEditorVideo")}
		</button>
	) : null;

	// BrewTube: once the video is up, the form has done its job; only this is left on screen.
	const uploadedNotice =
		phase.kind === "uploaded" ? (
			<div className={styles.success} role="status">
				<CircleCheck size={18} aria-hidden className={styles.successIcon} />
				<div className={styles.successText}>
					<p className={styles.successTitle}>{t("upload.uploadedTitle")}</p>
					<p className={styles.successBody}>
						{phase.url ? t("upload.uploadedBody") : t("upload.uploadedBodyNoLink")}
					</p>
				</div>
				{phase.url ? (
					<button
						type="button"
						className={`${styles.secondaryBtn} ${styles.successBtn}`}
						onClick={() => {
							if (phase.url) void window.electronAPI?.openExternalUrl?.(phase.url);
						}}
					>
						{t("upload.viewOnCbph")}
						<ExternalLink size={14} aria-hidden />
					</button>
				) : null}
			</div>
		) : null;

	const footer = (
		<div className={styles.actions}>
			<button type="button" className={styles.secondaryBtn} onClick={busy ? cancel : onClose}>
				{uploadedNotice ? tc("actions.close") : t("upload.cancel")}
			</button>
			{uploadedNotice ? null : (
				<button
					type="submit"
					form={`${id}-form`}
					className={styles.primaryBtn}
					disabled={!canSubmit}
				>
					{busy ? (
						<Loader2 size={15} aria-hidden className="animate-spin" />
					) : (
						<Upload size={15} aria-hidden />
					)}
					{t("upload.submit")}
				</button>
			)}
		</div>
	);

	return (
		<ModalShell
			open
			onClose={onClose}
			// A stray click beside the card must not throw away a render or an upload under way.
			closeOnBackdrop={!busy}
			title={t("upload.title")}
			subtitle={uploadedNotice ? undefined : t("upload.subtitle")}
			wide
			footer={footer}
		>
			{uploadedNotice ?? (
				<form id={`${id}-form`} className={styles.form} onSubmit={submit}>
					<div className={styles.field}>
						<div className={styles.fieldHeader}>
							<span className={styles.label} id={`${id}-file-label`}>
								{t("upload.file")}
							</span>
							{switchButton}
						</div>

						{source === "editor" ? (
							<div className={styles.editorVideo} data-testid="upload-editor-video">
								<FileVideo size={18} aria-hidden className={styles.editorVideoIcon} />
								<div className={styles.editorVideoText}>
									<span className={styles.editorVideoName}>{t("upload.editorVideo")}</span>
									<span className={styles.hint}>{t("upload.editorVideoHint")}</span>
								</div>
							</div>
						) : (
							<>
								{!hasEditorVideo ? (
									<p className={styles.hint}>{t("upload.noEditorVideo")}</p>
								) : null}
								<div className={styles.fileRow}>
									<button
										type="button"
										className={styles.secondaryBtn}
										aria-describedby={`${id}-file-label`}
										onClick={() => fileInputRef.current?.click()}
									>
										<FileVideo size={15} aria-hidden />
										{t("upload.chooseFile")}
									</button>
									<span className={styles.fileName} data-testid="upload-file-name">
										{file ? `${file.name} · ${formatMegabytes(file.size)}` : t("upload.noFile")}
									</span>
									<input
										ref={fileInputRef}
										type="file"
										accept="video/*"
										className={styles.hiddenInput}
										aria-labelledby={`${id}-file-label`}
										onChange={pickFile}
									/>
								</div>
							</>
						)}

						{source === "editor" && estimate ? (
							<VideoDetails
								durationSeconds={videoInfo?.durationSeconds ?? estimate.durationSeconds}
								width={videoInfo?.width ?? estimate.width}
								height={videoInfo?.height ?? estimate.height}
								size={
									videoInfo
										? formatSize(videoInfo.sizeBytes)
										: estimate.maxBytes
											? t("upload.details.sizeUpTo", { size: formatSize(estimate.maxBytes) })
											: null
								}
								format={t("upload.details.formatEditor", { fps: String(UPLOAD_EXPORT_FPS) })}
							/>
						) : null}
						{source === "file" && file ? (
							<VideoDetails
								durationSeconds={videoInfo?.durationSeconds ?? null}
								width={videoInfo?.width ?? null}
								height={videoInfo?.height ?? null}
								size={formatSize(videoInfo?.sizeBytes ?? file.size)}
								format={null}
							/>
						) : null}
					</div>

					<label className={styles.field}>
						<span className={styles.label}>{t("upload.videoTitle")}</span>
						<input
							className={styles.input}
							value={title}
							disabled={busy}
							maxLength={200}
							onChange={(event) => setTitle(event.target.value)}
						/>
					</label>

					<label className={styles.field}>
						<span className={styles.label}>
							{t("upload.description")} <span className={styles.hint}>{t("upload.optional")}</span>
						</span>
						<textarea
							className={styles.textarea}
							value={description}
							rows={3}
							disabled={busy}
							maxLength={5000}
							placeholder={t("upload.descriptionPlaceholder")}
							onChange={(event) => setDescription(event.target.value)}
						/>
					</label>

					<UploadTargetPicker value={target} onChange={setTarget} disabled={busy} />

					{exporting ? (
						<div className={styles.progress}>
							<div className={styles.progressLabel} role="status">
								{t("upload.exporting", { percent: Math.round(phase.fraction * 100) })}
							</div>
							<div
								className={styles.progressTrack}
								role="progressbar"
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={Math.round(phase.fraction * 100)}
							>
								<div
									className={styles.progressFill}
									style={{ width: `${Math.round(phase.fraction * 100)}%` }}
								/>
							</div>
						</div>
					) : uploading ? (
						<div className={styles.progress}>
							<div className={styles.progressLabel} role="status">
								{t("upload.uploading")}
							</div>
							<div className={styles.progressTrack} role="progressbar" aria-busy="true">
								<div className={styles.progressIndeterminate} />
							</div>
						</div>
					) : null}

					{phase.kind === "error" ? (
						<div className={styles.error} role="alert">
							<p className={styles.errorMessage}>{phase.message}</p>
							{phase.detail ? (
								<code className={styles.errorDetail} data-testid="upload-error-detail">
									{phase.detail}
								</code>
							) : null}
						</div>
					) : null}
				</form>
			)}
		</ModalShell>
	);
}

/** What to tell the person when CBPH didn't take the video. */
function uploadErrorMessage(
	result: Extract<CbphUploadResult, { ok: false }>,
	t: (key: string, vars?: Record<string, string>) => string,
): string {
	switch (result.code) {
		case "cbph":
			return t("upload.uploadFailed", { message: result.message });
		case "signed-out":
			return t("upload.signedOut");
		case "offline":
			return t("upload.offline");
		case "unreadable":
			return t("upload.unreadable");
		default:
			return t("upload.serverError");
	}
}

/** The video's facts as a short list; a fact not known (yet) is left out. */
function VideoDetails({
	durationSeconds,
	width,
	height,
	size,
	format,
}: {
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	size: string | null;
	format: string | null;
}) {
	const t = useScopedT("editor");
	const rows: Array<[string, string]> = [];
	if (durationSeconds !== null)
		rows.push([t("upload.details.duration"), formatDuration(durationSeconds)]);
	if (width !== null && height !== null) {
		rows.push([t("upload.details.resolution"), `${width} × ${height}`]);
	}
	if (size !== null) rows.push([t("upload.details.size"), size]);
	if (format !== null) rows.push([t("upload.details.format"), format]);
	if (rows.length === 0) return null;
	return (
		<dl className={styles.details} data-testid="upload-video-details">
			{rows.map(([label, value]) => (
				<div key={label} className={styles.detailsRow}>
					<dt>{label}</dt>
					<dd>{value}</dd>
				</div>
			))}
		</dl>
	);
}
