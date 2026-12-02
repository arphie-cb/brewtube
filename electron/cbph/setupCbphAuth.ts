// BrewTube: builds the CBPH sign-in for the main process and answers the renderer's calls
// (src/lib/cbph/auth.ts has the channels). Every window hears each change, so the editor's menu
// and the sign-in window stay in step with the main process.
import { stat } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, type IpcMain } from "electron";
import {
	CBPH_AUTH_CHANNELS,
	type CbphLogoutResult,
	type CbphSecondFactorMethod,
} from "../../src/lib/cbph/auth";
import { CBPH_UPLOAD_CHANNELS, type CbphUploadResult } from "../../src/lib/cbph/upload";
import { CBPH_UPLOAD_OPTIONS_CHANNELS } from "../../src/lib/cbph/uploadOptions";
import { type CbphAuth, createCbphAuth } from "./cbphAuth";
import { createCbphClient } from "./cbphClient";
import { cbphBaseUrl } from "./cbphConfig";
import { createCbphTokenStore, type SecretCipher } from "./cbphTokenStore";
import { describeVideo, readRecordingMedia } from "./recordingMedia";

const METHODS: readonly CbphSecondFactorMethod[] = ["totp", "email", "recovery"];

const VIDEO_TYPES: Record<string, string> = {
	".mp4": "video/mp4",
	".m4v": "video/mp4",
	".mov": "video/quicktime",
	".webm": "video/webm",
	".mkv": "video/x-matroska",
};

const asText = (value: unknown, max: number) =>
	typeof value === "string" && value.length <= max ? value : "";

export function setupCbphAuth(options: {
	ipcMain: IpcMain;
	userDataDir: string;
	cipher: SecretCipher;
	/** Why signing out now would lose work, or null when it is safe. */
	workInProgress: () => "unsaved" | "recording" | null;
}): CbphAuth {
	const baseUrl = cbphBaseUrl(app.isPackaged);
	// An address, never a secret: says which CBPH a "couldn't reach CBPH" is about.
	console.info(`[cbph] signing in with ${baseUrl}`);
	const auth = createCbphAuth(
		createCbphClient(baseUrl),
		createCbphTokenStore(options.userDataDir, options.cipher),
	);

	auth.onChange((state) => {
		for (const win of BrowserWindow.getAllWindows()) {
			if (!win.isDestroyed()) win.webContents.send(CBPH_AUTH_CHANNELS.stateChanged, state);
		}
	});

	const { ipcMain } = options;
	ipcMain.handle(CBPH_AUTH_CHANNELS.getState, () => auth.getState());
	ipcMain.handle(CBPH_AUTH_CHANNELS.login, (_event, email: unknown, password: unknown) =>
		auth.login(asText(email, 254), asText(password, 1024)),
	);
	ipcMain.handle(CBPH_AUTH_CHANNELS.sendEmailCode, (_event, challenge: unknown) =>
		auth.sendEmailCode(asText(challenge, 200)),
	);
	ipcMain.handle(
		CBPH_AUTH_CHANNELS.verify,
		(_event, challenge: unknown, method: unknown, code: unknown) =>
			auth.verify(
				asText(challenge, 200),
				METHODS.find((m) => m === method) ?? "totp",
				asText(code, 64),
			),
	);
	ipcMain.handle(CBPH_AUTH_CHANNELS.logout, async (): Promise<CbphLogoutResult> => {
		const blocker = options.workInProgress();
		if (blocker) return { ok: false, reason: blocker };
		await auth.logout();
		return { ok: true };
	});
	ipcMain.handle(CBPH_UPLOAD_OPTIONS_CHANNELS.projects, () => auth.projects());
	ipcMain.handle(CBPH_UPLOAD_OPTIONS_CHANNELS.tasks, (_event, projectId: unknown) =>
		auth.tasks(asText(projectId, 200)),
	);

	// Uploads under way, by idempotency key, so the page can stop one.
	const uploads = new Map<string, AbortController>();
	ipcMain.handle(CBPH_UPLOAD_CHANNELS.upload, async (_event, request: unknown) => {
		const fields = typeof request === "object" && request !== null ? request : {};
		const field = (key: string, max: number) =>
			asText((fields as Record<string, unknown>)[key], max);
		const key = field("idempotencyKey", 200);
		if (!key || uploads.has(key)) {
			const detail = key ? "this video is already uploading" : "no idempotency key";
			return { ok: false, code: "server", detail } satisfies CbphUploadResult;
		}
		const controller = new AbortController();
		uploads.set(key, controller);
		try {
			return await uploadRecording(auth, controller.signal, {
				filePath: field("filePath", 4096),
				name: field("name", 200).trim(),
				description: field("description", 5000).trim(),
				projectId: field("projectId", 200) || null,
				taskId: field("taskId", 200) || null,
				idempotencyKey: key,
			});
		} finally {
			uploads.delete(key);
		}
	});
	ipcMain.handle(CBPH_UPLOAD_CHANNELS.describe, (_event, filePath: unknown) => {
		const target = asText(filePath, 4096);
		return path.isAbsolute(target) ? describeVideo(target) : null;
	});
	ipcMain.handle(CBPH_UPLOAD_CHANNELS.cancel, (_event, key: unknown) => {
		uploads.get(asText(key, 200))?.abort();
	});

	return auth;
}

/** Gathers what CBPH is told about the video, then sends it. The thumbnail is temporary. */
async function uploadRecording(
	auth: CbphAuth,
	signal: AbortSignal,
	request: {
		filePath: string;
		name: string;
		description: string;
		projectId: string | null;
		taskId: string | null;
		idempotencyKey: string;
	},
): Promise<CbphUploadResult> {
	const filePath = path.isAbsolute(request.filePath) ? request.filePath : "";
	const isFile = filePath
		? await stat(filePath).then(
				(s) => s.isFile(),
				() => false,
			)
		: false;
	if (!isFile) {
		return { ok: false, code: "unreadable", detail: `not a readable file: ${request.filePath}` };
	}

	const media = await readRecordingMedia(filePath);
	try {
		if (signal.aborted) return { ok: false, code: "cancelled" };
		const fileName = path.basename(filePath);
		return await auth.uploadRecording(
			{
				filePath,
				fileName,
				contentType:
					VIDEO_TYPES[path.extname(fileName).toLowerCase()] ?? "application/octet-stream",
				thumbnailPath: media.thumbnailPath,
				recordedAt: media.recordedAt,
				durationSeconds: media.durationSeconds,
				name: request.name || path.parse(fileName).name,
				description: request.description,
				projectId: request.projectId,
				taskId: request.taskId,
				idempotencyKey: request.idempotencyKey,
			},
			signal,
		);
	} finally {
		await media.dispose();
	}
}
