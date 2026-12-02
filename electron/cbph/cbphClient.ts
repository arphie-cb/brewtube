// BrewTube: the CBPH app API (cbhub: src/app/api/app/v1). Only the main process calls it: the
// token never reaches a renderer. Nothing sent or received here is logged.
import type {
	CbphAuthError,
	CbphSecondFactorMethod,
	CbphSendCodeResult,
	CbphUser,
} from "../../src/lib/cbph/auth";
import type { CbphUploadResult } from "../../src/lib/cbph/upload";
import type { CbphListResult, CbphProject, CbphTask } from "../../src/lib/cbph/uploadOptions";
import { type MultipartPart, type PostMultipart, postMultipart } from "./multipartUpload";

/** Sign-in steps wait this long for CBPH; re-checking a saved sign-in waits less (see `me`). */
const REQUEST_TIMEOUT_MS = 15_000;
const RECHECK_TIMEOUT_MS = 8_000;

export type SignedIn = { status: "signed-in"; token: string; user: CbphUser };

export type ClientLoginResult =
	| SignedIn
	| {
			status: "two-factor";
			challenge: string;
			methods: Record<CbphSecondFactorMethod, boolean>;
			primary: "totp" | "email" | null;
	  }
	| ({ status: "error" } & CbphAuthError);

export type ClientVerifyResult = SignedIn | ({ status: "error"; restart: boolean } & CbphAuthError);

/** `signed-out`: CBPH says the token no longer signs anyone in. `unreachable`: no answer to go on. */
export type ClientMeResult =
	| { status: "ok"; user: CbphUser }
	| { status: "signed-out" }
	| { status: "unreachable" };

export interface CbphClient {
	login(email: string, password: string): Promise<ClientLoginResult>;
	sendEmailCode(challenge: string): Promise<CbphSendCodeResult>;
	verify(
		challenge: string,
		method: CbphSecondFactorMethod,
		code: string,
	): Promise<ClientVerifyResult>;
	me(token: string): Promise<ClientMeResult>;
	logout(token: string): Promise<void>;
	/** The Upload page's optional project and task (cbhub: services/api/app-upload-options.ts). */
	projects(token: string): Promise<CbphListResult<CbphProject>>;
	tasks(token: string, projectId: string): Promise<CbphListResult<CbphTask>>;
	/** Sends a video to CBPH (POST recordings). `signal` stops it: the result is then `cancelled`. */
	uploadRecording(
		token: string,
		recording: RecordingUpload,
		signal?: AbortSignal,
	): Promise<CbphUploadResult>;
}

/** The fields of POST /api/app/v1/recordings, as the main process has gathered them. */
export interface RecordingUpload {
	/** Streamed from disk as the upload goes, never read into memory. */
	filePath: string;
	fileName: string;
	contentType: string;
	/** A JPEG on disk, or null to leave the thumbnail out. */
	thumbnailPath: string | null;
	recordedAt: Date;
	durationSeconds: number | null;
	name: string;
	description: string;
	projectId: string | null;
	taskId: string | null;
	idempotencyKey: string;
}

/** `reason`: why nothing answered (refused, timed out, DNS…), for the Upload page's detail. */
type Reply =
	| { kind: "reply"; status: number; body: unknown; text?: string; requestId?: string | null }
	| { kind: "unreachable"; reason: string };

/** fetch's failure in a line: undici hides the useful part (ECONNREFUSED, ENOTFOUND) in `cause`. */
function unreachableReason(error: unknown): string {
	if (!(error instanceof Error)) return String(error);
	if (error.name === "TimeoutError") return "timed out";
	const cause = (error as { cause?: unknown }).cause;
	if (cause instanceof Error) {
		const code = (cause as { code?: unknown }).code;
		return typeof code === "string" && !cause.message.includes(code)
			? `${code}: ${cause.message}`
			: cause.message;
	}
	return error.message;
}

/** What went wrong with a request, for a person to read or send on: never the token. */
/** How much of a non-JSON answer (an HTML error page, a proxy's text) the detail quotes. */
const MAX_QUOTED_TEXT = 300;

/** Tags and runs of whitespace out, so an HTML error page reads as its words. */
function plainText(text: string): string {
	return text
		.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** What went wrong with a request, for a person to read or send on: never the token. The first
 *  line is the request and its status; the lines after carry everything else the answer said
 *  (per-field errors, any other fields, a non-JSON body, the request id), for a lead on a 500. */
function replyDetail(method: string, url: string, reply: Reply): string {
	if (reply.kind === "unreachable") return `${method} ${url} → no answer (${reply.reason})`;
	const body = isRecord(reply.body) ? reply.body : null;
	const code = typeof body?.code === "string" ? body.code : null;
	const lines = [`${method} ${url} → HTTP ${reply.status}${code ? ` (${code})` : ""}`];
	if (body) {
		const { error: _shown, code: _inFirstLine, fieldErrors, ...rest } = body;
		if (isRecord(fieldErrors)) {
			for (const [field, message] of Object.entries(fieldErrors)) {
				lines.push(`${field}: ${typeof message === "string" ? message : JSON.stringify(message)}`);
			}
		}
		for (const [key, value] of Object.entries(rest)) {
			lines.push(`${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
		}
	} else if (reply.text) {
		const said = plainText(reply.text);
		if (said) {
			const quoted = said.length > MAX_QUOTED_TEXT ? `${said.slice(0, MAX_QUOTED_TEXT)}…` : said;
			lines.push(`response: ${quoted}`);
		}
	}
	if (reply.requestId) lines.push(`request id: ${reply.requestId}`);
	return lines.join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function asUser(value: unknown): CbphUser | null {
	if (!isRecord(value)) return null;
	const { id, name, email } = value;
	if (typeof id !== "string" || typeof name !== "string" || typeof email !== "string") return null;
	return { id, name, email };
}

/** CBPH's `{ error, code }` as a person-facing failure, or `server` when it isn't one. */
function cbphError(reply: Reply): CbphAuthError {
	if (reply.kind === "unreachable") return { code: "offline" };
	if (isRecord(reply.body) && typeof reply.body.error === "string") {
		return { code: "cbph", message: reply.body.error };
	}
	return { code: "server" };
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

function asProject(value: unknown): CbphProject | null {
	if (!isRecord(value)) return null;
	const id = text(value.id);
	const name = text(value.name);
	if (!id || !name) return null;
	return { id, name, reference: text(value.reference) ?? "", client: text(value.client) };
}

function asTask(value: unknown): CbphTask | null {
	if (!isRecord(value)) return null;
	const id = text(value.id);
	const name = text(value.name);
	if (!id || !name) return null;
	return { id, name, reference: text(value.reference) ?? "", status: text(value.status) };
}

/** Where CBPH says the new recording can be watched, if its answer says. */
function recordingUrl(body: unknown): string | null {
	if (!isRecord(body)) return null;
	const nested = isRecord(body.recording) ? body.recording : {};
	const url = text(body.url) ?? text(body.shareUrl) ?? text(nested.url) ?? text(nested.shareUrl);
	return url?.startsWith("https://") || url?.startsWith("http://") ? url : null;
}

export function recordingParts(recording: RecordingUpload): MultipartPart[] {
	const parts: MultipartPart[] = [
		{
			name: "file",
			filePath: recording.filePath,
			fileName: recording.fileName,
			contentType: recording.contentType,
		},
	];
	if (recording.thumbnailPath) {
		parts.push({
			name: "thumbnail",
			filePath: recording.thumbnailPath,
			fileName: "thumbnail.jpg",
			contentType: "image/jpeg",
		});
	}
	parts.push({ name: "recordedAt", value: recording.recordedAt.toISOString() });
	if (recording.durationSeconds !== null) {
		const seconds = Math.max(1, Math.round(recording.durationSeconds));
		parts.push({ name: "durationSeconds", value: String(seconds) });
	}
	parts.push({ name: "name", value: recording.name });
	if (recording.description) parts.push({ name: "description", value: recording.description });
	if (recording.projectId) parts.push({ name: "projectId", value: recording.projectId });
	if (recording.taskId) parts.push({ name: "taskId", value: recording.taskId });
	return parts;
}

function signedInFrom(body: unknown): SignedIn | null {
	if (!isRecord(body) || body.status !== "signed_in" || typeof body.token !== "string") return null;
	const user = asUser(body.user);
	return user ? { status: "signed-in", token: body.token, user } : null;
}

export function createCbphClient(
	baseUrl: string,
	fetchImpl: typeof fetch = fetch,
	/** Uploads go through this, not fetch: see multipartUpload.ts for why. */
	postMultipartImpl: PostMultipart = postMultipart,
): CbphClient {
	const api = (path: string) => `${baseUrl.replace(/\/+$/, "")}/api/app/v1/${path}`;

	async function call(
		method: "GET" | "POST",
		path: string,
		options: {
			body?: unknown;
			token?: string;
			timeoutMs?: number;
		} = {},
	): Promise<Reply> {
		const headers: Record<string, string> = { Accept: "application/json" };
		if (options.body !== undefined) headers["Content-Type"] = "application/json";
		if (options.token) headers.Authorization = `Bearer ${options.token}`;
		let response: Response;
		try {
			response = await fetchImpl(api(path), {
				method,
				headers,
				body: options.body === undefined ? undefined : JSON.stringify(options.body),
				signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
				redirect: "error",
			});
		} catch (error) {
			return { kind: "unreachable", reason: unreachableReason(error) };
		}
		let body: unknown = null;
		if (response.status !== 204) {
			try {
				body = await response.json();
			} catch {
				body = null;
			}
		}
		return { kind: "reply", status: response.status, body };
	}

	return {
		async login(email, password) {
			const reply = await call("POST", "login", { body: { email, password } });
			if (reply.kind === "reply" && reply.status === 200 && isRecord(reply.body)) {
				const signedIn = signedInFrom(reply.body);
				if (signedIn) return signedIn;
				const { challenge, methods, primary } = reply.body;
				if (
					reply.body.status === "two_factor" &&
					typeof challenge === "string" &&
					isRecord(methods)
				) {
					return {
						status: "two-factor",
						challenge,
						methods: {
							totp: methods.totp === true,
							email: methods.email === true,
							recovery: methods.recovery === true,
						},
						primary: primary === "totp" || primary === "email" ? primary : null,
					};
				}
				return { status: "error", code: "server" };
			}
			return { status: "error", ...cbphError(reply) };
		},

		async sendEmailCode(challenge) {
			const reply = await call("POST", "login/email-code", { body: { challenge } });
			if (reply.kind === "reply" && reply.status === 204) return { ok: true };
			return { ok: false, ...cbphError(reply) };
		},

		async verify(challenge, method, code) {
			const reply = await call("POST", "login/verify", { body: { challenge, method, code } });
			if (reply.kind === "reply" && reply.status === 200) {
				return signedInFrom(reply.body) ?? { status: "error", restart: false, code: "server" };
			}
			const restart =
				reply.kind === "reply" &&
				isRecord(reply.body) &&
				(reply.body.code === "expired" ||
					reply.body.code === "locked" ||
					reply.body.code === "must_change_password");
			return { status: "error", restart, ...cbphError(reply) };
		},

		async me(token) {
			const reply = await call("GET", "me", { token, timeoutMs: RECHECK_TIMEOUT_MS });
			if (reply.kind === "unreachable") return { status: "unreachable" };
			if (reply.status === 401) return { status: "signed-out" };
			const user = reply.status === 200 && isRecord(reply.body) ? asUser(reply.body.user) : null;
			// A 5xx or a garbled answer says nothing about the account: keep the saved sign-in.
			return user ? { status: "ok", user } : { status: "unreachable" };
		},

		async logout(token) {
			// Best effort: the app forgets the token whether or not CBPH heard about it.
			await call("POST", "logout", { token, timeoutMs: RECHECK_TIMEOUT_MS });
		},

		projects: (token) => list(token, "projects", "projects", asProject),

		tasks: (token, projectId) =>
			list(token, `projects/${encodeURIComponent(projectId)}/tasks`, "tasks", asTask),

		async uploadRecording(token, recording, signal) {
			const url = api("recordings");
			let reply: Reply;
			try {
				const answer = await postMultipartImpl(
					url,
					{
						Accept: "application/json",
						Authorization: `Bearer ${token}`,
						"Idempotency-Key": recording.idempotencyKey,
					},
					recordingParts(recording),
					signal,
				);
				reply = { kind: "reply", ...answer };
			} catch (error) {
				reply = { kind: "unreachable", reason: unreachableReason(error) };
			}
			if (signal?.aborted) return { ok: false, code: "cancelled" };
			if (reply.kind === "reply" && reply.status === 401) return { ok: false, code: "signed-out" };
			if (reply.kind === "reply" && reply.status >= 200 && reply.status < 300) {
				return { ok: true, url: recordingUrl(reply.body) };
			}
			return {
				ok: false,
				...cbphError(reply),
				detail: replyDetail("POST", url, reply),
			};
		},
	};

	/** A whole list from CBPH, dropping any entry it can't read rather than failing the list. */
	async function list<T>(
		token: string,
		path: string,
		key: string,
		parse: (value: unknown) => T | null,
	): Promise<CbphListResult<T>> {
		const reply = await call("GET", path, { token });
		if (reply.kind === "reply" && reply.status === 401) return { ok: false, code: "signed-out" };
		if (reply.kind === "reply" && reply.status === 200 && isRecord(reply.body)) {
			const raw = reply.body[key];
			if (Array.isArray(raw)) {
				return { ok: true, items: raw.map(parse).filter((item): item is T => item !== null) };
			}
		}
		if (reply.kind === "reply" && reply.status === 200) return { ok: false, code: "server" };
		return { ok: false, ...cbphError(reply) };
	}
}
