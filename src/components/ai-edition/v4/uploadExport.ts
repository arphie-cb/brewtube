// BrewTube: renders the editor's project to an MP4 for upload, through the same native exporter,
// clip list and output size as the Export dialog (ExportDialog.tsx: buildNativeClipList,
// mp4OutputDims), so what CBPH receives is exactly what Export would have produced.
//
// Fixed settings, no dialog: 1080p ("good", the Export dialog's default tier) at 30 fps, H.264.
// A bug video is about legibility, not motion, and 30 fps keeps the upload about half the size.
// The file lands in the recordings folder and stays there until the upload succeeds.
import { prepareClickSound } from "@/lib/ai-edition/clickSound";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { exportIsSilent, removeAudioStream } from "@/lib/exporter/audioExport";
import { outputFrameCount } from "@/lib/exporter/outputFrameCount";
import { cancelExportNative, exportMultiNative } from "@/native";
import { NativeBridgeRequestError } from "@/native/client";
import { buildSceneDescription } from "@/native/sceneDescription";
import { buildNativeClipList, mp4OutputDims } from "../ExportDialog";

export const UPLOAD_EXPORT_FPS = 30;
export const UPLOAD_EXPORT_QUALITY = "good";

/** The project's file name for an upload: its title made safe, plus the moment it was rendered. */
export function uploadFileName(title: string, now: Date = new Date()): string {
	const safe = (title || "BrewTube")
		.replace(/[^a-z0-9-_]+/gi, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 60);
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `${safe || "BrewTube"}-${stamp}.mp4`;
}

export function joinPath(dir: string, file: string): string {
	const separator = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
	return dir.endsWith(separator) ? `${dir}${file}` : `${dir}${separator}${file}`;
}

/** What the upload's render will be, worked out before it runs. `maxBytes` is the encoder's
 *  target bitrate over the whole run, so the file is that size at most, and screen recordings
 *  usually come out well under it. */
export interface UploadExportEstimate {
	durationSeconds: number;
	width: number | null;
	height: number | null;
	maxBytes: number | null;
}

/** The estimate for the editor's video, or null when there is nothing to render. */
export function estimateUploadExport(document: AxcutDocument): UploadExportEstimate | null {
	const clips = buildNativeClipList(document);
	if (clips.length === 0) return null;
	const scene = buildSceneDescription(document);
	const durationSeconds =
		outputFrameCount(clips, scene.speedRegions, UPLOAD_EXPORT_FPS) / UPLOAD_EXPORT_FPS;
	const dims = mp4OutputDims(document, UPLOAD_EXPORT_QUALITY, UPLOAD_EXPORT_FPS);
	return {
		durationSeconds,
		width: dims?.width ?? null,
		height: dims?.height ?? null,
		maxBytes: dims?.bitrate ? Math.round((dims.bitrate * durationSeconds) / 8) : null,
	};
}

export interface UploadExport {
	/** Resolves with the MP4's path, or null when it was cancelled. */
	done: Promise<string | null>;
	cancel(): void;
}

/** Starts rendering the project. `onProgress` gets 0..1. Throws (through `done`) on failure. */
export function startUploadExport(
	document: AxcutDocument,
	onProgress: (fraction: number) => void,
): UploadExport {
	const jobId = crypto.randomUUID();
	let cancelled = false;

	const done = (async (): Promise<string | null> => {
		const clips = buildNativeClipList(document);
		if (clips.length === 0) throw new Error("nothing-to-export");
		const recordings = await window.electronAPI?.getRecordingsDir?.();
		if (!recordings?.path) throw new Error("no-recordings-folder");
		const outPath = joinPath(recordings.path, uploadFileName(document.project.title));

		// The click sound is read into a cache the scene build reads synchronously; a click that
		// won't load must not cost the upload.
		await prepareClickSound(document).catch(() => undefined);
		if (cancelled) return null;

		const scene = buildSceneDescription(document);
		const totalFrames = outputFrameCount(clips, scene.speedRegions, UPLOAD_EXPORT_FPS);
		const unsubscribe = window.electronAPI?.onNativeExportProgress?.((frames, exportId) => {
			if (exportId !== jobId || cancelled || totalFrames <= 0) return;
			onProgress(Math.min(1, frames / totalFrames));
		});
		try {
			const dims = mp4OutputDims(document, UPLOAD_EXPORT_QUALITY, UPLOAD_EXPORT_FPS);
			await exportMultiNative(
				clips,
				outPath,
				JSON.stringify(scene),
				{
					width: dims?.width,
					height: dims?.height,
					fps: UPLOAD_EXPORT_FPS,
					codec: "h264",
					bitrate: dims?.bitrate,
				},
				jobId,
			);
			if (cancelled) return null;
			if (exportIsSilent(document, scene)) await removeAudioStream(outPath);
			onProgress(1);
			return outPath;
		} catch (error) {
			if (cancelled) return null;
			if (error instanceof NativeBridgeRequestError && error.code === "CANCELLED") return null;
			throw error;
		} finally {
			unsubscribe?.();
		}
	})();

	return {
		done,
		cancel() {
			if (cancelled) return;
			cancelled = true;
			void cancelExportNative(jobId).catch(() => undefined);
		},
	};
}
