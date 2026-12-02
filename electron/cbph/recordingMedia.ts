// BrewTube: what CBPH is told about a video besides the file itself: how long it runs, a JPEG
// thumbnail, and when it was recorded. ffmpeg reads the first two; without ffmpeg, or with a
// file it can't read, they are left out and the upload still goes.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveFfmpeg } from "../media/audioPeaks";

/** Past this, ffmpeg is wedged, not working. */
const FFMPEG_TIMEOUT_MS = 30_000;

/** Seconds from `ffmpeg -i`'s "Duration: 00:02:22.15", or null when it has none. */
export function parseDurationSeconds(listing: string): number | null {
	const match = listing.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
	if (!match) return null;
	const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
	return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/** The first video stream's picture size from `ffmpeg -i`'s listing ("Video: h264 …, 1920x1080"). */
export function parseVideoSize(listing: string): { width: number; height: number } | null {
	const line = listing.split("\n").find((l) => /Stream #\S+.*: Video:/.test(l));
	const match = line?.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
	return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
}

/** The Upload page's facts about a file on this computer, or null when it isn't one. */
export interface VideoInfo {
	sizeBytes: number;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
}

export async function describeVideo(videoPath: string): Promise<VideoInfo | null> {
	const info = await stat(videoPath).catch(() => null);
	if (!info?.isFile()) return null;
	const ffmpeg = resolveFfmpeg();
	const listing = ffmpeg
		? await run(ffmpeg, ["-hide_banner", "-i", videoPath]).catch(() => "")
		: "";
	const size = parseVideoSize(listing);
	return {
		sizeBytes: info.size,
		durationSeconds: parseDurationSeconds(listing),
		width: size?.width ?? null,
		height: size?.height ?? null,
	};
}

/** One frame, a second in (or halfway through a shorter video), at most 1280 wide. */
export function thumbnailArgs(
	videoPath: string,
	durationSeconds: number | null,
	outPath: string,
): string[] {
	const at = durationSeconds === null ? 0 : Math.min(1, durationSeconds / 2);
	return [
		"-hide_banner",
		"-y",
		"-ss",
		at.toFixed(3),
		"-i",
		videoPath,
		"-frames:v",
		"1",
		"-vf",
		"scale='min(1280,iw)':-2",
		"-q:v",
		"3",
		outPath,
	];
}

export interface RecordingMedia {
	durationSeconds: number | null;
	/** A temporary JPEG; `dispose` removes it. */
	thumbnailPath: string | null;
	recordedAt: Date;
	dispose(): Promise<void>;
}

export async function readRecordingMedia(videoPath: string): Promise<RecordingMedia> {
	const info = await stat(videoPath);
	// When the file was made: an export's own render, or the take a picked file came from.
	const recordedAt = info.birthtimeMs > 0 ? info.birthtime : info.mtime;
	const ffmpeg = resolveFfmpeg();
	if (!ffmpeg) {
		return {
			durationSeconds: null,
			thumbnailPath: null,
			recordedAt,
			dispose: () => Promise.resolve(),
		};
	}

	const durationSeconds = parseDurationSeconds(
		await run(ffmpeg, ["-hide_banner", "-i", videoPath]).catch(() => ""),
	);
	const outPath = path.join(os.tmpdir(), `brewtube-thumb-${randomUUID()}.jpg`);
	const made = await run(ffmpeg, thumbnailArgs(videoPath, durationSeconds, outPath), {
		check: true,
	})
		.then(() => stat(outPath))
		.then((thumb) => thumb.size > 0)
		.catch(() => false);
	const dispose = () => rm(outPath, { force: true });
	if (!made) await dispose();
	return { durationSeconds, thumbnailPath: made ? outPath : null, recordedAt, dispose };
}

/** Runs ffmpeg and resolves with its stderr; with `check`, a non-zero exit rejects. */
function run(bin: string, args: string[], options: { check?: boolean } = {}): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";
		const timer = setTimeout(() => child.kill(), FFMPEG_TIMEOUT_MS);
		child.stderr?.on("data", (chunk) => {
			stderr += String(chunk);
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			if (code === 0 || !options.check) resolve(stderr);
			else reject(new Error(`ffmpeg exited ${code}`));
		});
	});
}
