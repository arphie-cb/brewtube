// BrewTube: the CBPH projects and tasks an upload can be filed against (both optional). The main
// process fetches them with the signed-in token (cbhub: GET /api/app/v1/projects and
// /projects/{id}/tasks), so the lists are exactly what CBPH lets this person see.
import type { CbphAuthError } from "./auth";

export interface CbphProject {
	id: string;
	/** CBPH's short project code. */
	reference: string;
	name: string;
	client: string | null;
}

export interface CbphTask {
	id: string;
	/** The ticket reference people quote, e.g. QA-123. */
	reference: string;
	name: string;
	status: string | null;
}

/** `signed-out`: the sign-in ended on CBPH's side; the app is already showing the sign-in window. */
export type CbphListResult<T> =
	| { ok: true; items: T[] }
	| ({ ok: false } & (CbphAuthError | { code: "signed-out" }));

/** What the preload exposes as `window.electronAPI.cbphUploadOptions`. */
export interface CbphUploadOptionsApi {
	projects(): Promise<CbphListResult<CbphProject>>;
	tasks(projectId: string): Promise<CbphListResult<CbphTask>>;
}

export const CBPH_UPLOAD_OPTIONS_CHANNELS = {
	projects: "cbph-upload-options:projects",
	tasks: "cbph-upload-options:tasks",
} as const;
