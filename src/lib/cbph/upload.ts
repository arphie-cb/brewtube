// BrewTube: sending a video to CBPH (cbhub: POST /api/app/v1/recordings, multipart). The renderer
// names a file on this computer and what to file it as; the main process reads the file, makes
// the thumbnail and works out the duration, and sends it with the signed-in token, which never
// reaches a renderer.
import type { CbphAuthError } from "./auth";

export interface CbphUploadRequest {
	/** The MP4 on this computer: the editor's export, or a file the person picked. */
	filePath: string;
	name: string;
	description: string;
	projectId: string | null;
	taskId: string | null;
	/** One per video: a retry of the same video sends the same key, so CBPH never files it twice. */
	idempotencyKey: string;
}

/** `url`: where CBPH shows the recording, when its answer names one. `detail`: the request and
 *  what came back (address, HTTP status, CBPH's error code, or why nothing answered), shown
 *  under the message so a failure can be told apart and reported. */
export type CbphUploadResult =
	| { ok: true; url: string | null }
	| ({ ok: false; detail?: string } & (
			| CbphAuthError
			| { code: "signed-out" | "cancelled" | "unreadable" }
	  ));

/** A video file's facts, for the Upload page to show before it's sent. */
export interface CbphVideoInfo {
	sizeBytes: number;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
}

/** What the preload exposes as `window.electronAPI.cbphUpload`. */
export interface CbphUploadApi {
	upload(request: CbphUploadRequest): Promise<CbphUploadResult>;
	/** Stops the upload with this key; its `upload` call then resolves `cancelled`. */
	cancel(idempotencyKey: string): Promise<void>;
	/** The file's size, length and picture size; null when it can't be read. */
	describe(filePath: string): Promise<CbphVideoInfo | null>;
}

export const CBPH_UPLOAD_CHANNELS = {
	upload: "cbph-upload:upload",
	cancel: "cbph-upload:cancel",
	describe: "cbph-upload:describe",
} as const;
