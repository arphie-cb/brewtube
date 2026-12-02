import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AxcutDocument } from "@/lib/ai-edition/schema";

const native = vi.hoisted(() => ({ exportMultiNative: vi.fn(), cancelExportNative: vi.fn() }));
const exportDialog = vi.hoisted(() => ({ buildNativeClipList: vi.fn(), mp4OutputDims: vi.fn() }));

vi.mock("@/native", () => native);
vi.mock("@/native/client", () => ({ NativeBridgeRequestError: class extends Error {} }));
vi.mock("@/native/sceneDescription", () => ({
	buildSceneDescription: () => ({ speedRegions: [] }),
}));
vi.mock("@/lib/ai-edition/clickSound", () => ({ prepareClickSound: async () => undefined }));
vi.mock("@/lib/exporter/audioExport", () => ({
	exportIsSilent: () => false,
	removeAudioStream: vi.fn(),
}));
vi.mock("@/lib/exporter/outputFrameCount", () => ({ outputFrameCount: () => 100 }));
vi.mock("../ExportDialog", () => exportDialog);

import {
	estimateUploadExport,
	joinPath,
	startUploadExport,
	UPLOAD_EXPORT_FPS,
	uploadFileName,
} from "./uploadExport";

const doc = { project: { title: "Login bug / step 2" } } as unknown as AxcutDocument;
let progressListener: ((frames: number, exportId?: string) => void) | null = null;

beforeEach(() => {
	vi.clearAllMocks();
	exportDialog.buildNativeClipList.mockReturnValue([{ screenPath: "/rec/take.mp4" }]);
	exportDialog.mp4OutputDims.mockReturnValue({ width: 1920, height: 1080, bitrate: 8_000_000 });
	native.cancelExportNative.mockResolvedValue({ accepted: true });
	vi.stubGlobal("window", {
		electronAPI: {
			getRecordingsDir: async () => ({ path: "/Users/qa/Recordings", isDefault: true }),
			onNativeExportProgress: (cb: (frames: number, exportId?: string) => void) => {
				progressListener = cb;
				return () => {
					progressListener = null;
				};
			},
		},
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
});

describe("uploadFileName", () => {
	it("makes the title safe and stamps it with the time", () => {
		expect(uploadFileName("Login bug / step 2", new Date(2026, 11, 1, 9, 5, 7))).toBe(
			"Login_bug_step_2-20261201-090507.mp4",
		);
		expect(uploadFileName("", new Date(2026, 0, 2, 3, 4, 5))).toBe("BrewTube-20260102-030405.mp4");
	});
});

describe("joinPath", () => {
	it("uses the folder's own separator", () => {
		expect(joinPath("/Users/qa/Recordings", "a.mp4")).toBe("/Users/qa/Recordings/a.mp4");
		expect(joinPath("C:\\Users\\qa\\Videos\\", "a.mp4")).toBe("C:\\Users\\qa\\Videos\\a.mp4");
	});
});

describe("startUploadExport", () => {
	it("renders the editor's clips to an H.264 MP4 at 30 fps in the recordings folder", async () => {
		let finish: () => void = () => undefined;
		native.exportMultiNative.mockImplementation(
			(_clips, _out, _scene, _params, exportId: string) =>
				new Promise((resolve) => {
					progressListener?.(50, exportId);
					progressListener?.(50, "someone-else");
					finish = () => resolve({});
				}),
		);
		const progress: number[] = [];
		const job = startUploadExport(doc, (fraction) => progress.push(fraction));
		await vi.waitFor(() => expect(native.exportMultiNative).toHaveBeenCalled());
		finish();
		const path = await job.done;

		expect(path).toMatch(/^\/Users\/qa\/Recordings\/Login_bug_step_2-\d{8}-\d{6}\.mp4$/);
		const [clips, outPath, , params] = native.exportMultiNative.mock.calls[0];
		expect(clips).toEqual([{ screenPath: "/rec/take.mp4" }]);
		expect(outPath).toBe(path);
		expect(params).toMatchObject({
			width: 1920,
			height: 1080,
			fps: UPLOAD_EXPORT_FPS,
			codec: "h264",
		});
		expect(exportDialog.mp4OutputDims).toHaveBeenCalledWith(doc, "good", 30);
		// Only its own export's frames count.
		expect(progress).toEqual([0.5, 1]);
	});

	it("refuses an editor with nothing on the timeline", async () => {
		exportDialog.buildNativeClipList.mockReturnValue([]);
		await expect(startUploadExport(doc, () => undefined).done).rejects.toThrow("nothing-to-export");
		expect(native.exportMultiNative).not.toHaveBeenCalled();
	});

	it("cancels its own export, and resolves with no file", async () => {
		native.exportMultiNative.mockImplementation(() => new Promise(() => undefined));
		const job = startUploadExport(doc, () => undefined);
		await vi.waitFor(() => expect(native.exportMultiNative).toHaveBeenCalled());
		const exportId = native.exportMultiNative.mock.calls[0][4];
		job.cancel();
		job.cancel();
		expect(native.cancelExportNative).toHaveBeenCalledTimes(1);
		expect(native.cancelExportNative).toHaveBeenCalledWith(exportId);
	});
});

describe("estimateUploadExport", () => {
	it("gives the render's length, size on screen, and the most it can weigh", () => {
		// 100 frames at 30 fps; 8 Mb/s over 3.33 s is 3.33 MB.
		expect(estimateUploadExport(doc)).toEqual({
			durationSeconds: 100 / UPLOAD_EXPORT_FPS,
			width: 1920,
			height: 1080,
			maxBytes: Math.round((8_000_000 * (100 / UPLOAD_EXPORT_FPS)) / 8),
		});
	});

	it("gives null with nothing to render, and no size when the output size is unknown", () => {
		exportDialog.buildNativeClipList.mockReturnValueOnce([]);
		expect(estimateUploadExport(doc)).toBeNull();
		exportDialog.mp4OutputDims.mockReturnValueOnce(null);
		expect(estimateUploadExport(doc)).toMatchObject({ width: null, height: null, maxBytes: null });
	});
});
