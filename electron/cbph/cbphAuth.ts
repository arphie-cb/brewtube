// BrewTube: who is signed in with CBPH, and the steps that change it. The main process asks
// `isSignedIn()` before it opens any window (main.ts: createWindow), and listens for changes to
// swap the sign-in window for the recording bar and back.
//
// Rules:
//  - A saved sign-in is trusted at launch, so the app opens at once and works offline; it is
//    re-checked with CBPH in the background, and only CBPH saying "signed out" (401) ends it.
//    No answer, or a server error, keeps it.
//  - The token is written to secure storage before the app counts as signed in: if it can't be
//    kept safely, the sign-in fails instead of living only in memory.
import type {
	CbphAuthState,
	CbphLoginResult,
	CbphSecondFactorMethod,
	CbphSendCodeResult,
	CbphVerifyResult,
} from "../../src/lib/cbph/auth";
import type { CbphUploadResult } from "../../src/lib/cbph/upload";
import type { CbphListResult, CbphProject, CbphTask } from "../../src/lib/cbph/uploadOptions";
import type { CbphClient, RecordingUpload, SignedIn } from "./cbphClient";
import { type CbphTokenStore, SecureStorageUnavailableError } from "./cbphTokenStore";

export interface CbphAuth {
	getState(): CbphAuthState;
	isSignedIn(): boolean;
	/** Re-checks a saved sign-in with CBPH. Never throws. */
	recheck(): Promise<void>;
	login(email: string, password: string): Promise<CbphLoginResult>;
	sendEmailCode(challenge: string): Promise<CbphSendCodeResult>;
	verify(
		challenge: string,
		method: CbphSecondFactorMethod,
		code: string,
	): Promise<CbphVerifyResult>;
	/** Forgets the sign-in here, and tells CBPH to end it. */
	logout(): Promise<void>;
	onChange(listener: (state: CbphAuthState) => void): () => void;
	/** The Upload page's optional project and task, as this person may see them. */
	projects(): Promise<CbphListResult<CbphProject>>;
	tasks(projectId: string): Promise<CbphListResult<CbphTask>>;
	/** Sends a video to CBPH as the signed-in person. */
	uploadRecording(recording: RecordingUpload, signal?: AbortSignal): Promise<CbphUploadResult>;
}

export function createCbphAuth(client: CbphClient, store: CbphTokenStore): CbphAuth {
	const saved = store.read();
	let token: string | null = saved?.token ?? null;
	let state: CbphAuthState = saved
		? { status: "signed-in", user: saved.user, offline: false }
		: { status: "signed-out" };
	const listeners = new Set<(state: CbphAuthState) => void>();

	function setState(next: CbphAuthState) {
		state = next;
		for (const listener of listeners) listener(next);
	}

	function signOutLocally() {
		token = null;
		store.clear();
		setState({ status: "signed-out" });
	}

	/** Keeps a fresh sign-in, or explains why it couldn't be kept. */
	function keep(signedIn: SignedIn): { status: "signed-in"; user: SignedIn["user"] } | null {
		try {
			store.write({ token: signedIn.token, user: signedIn.user });
		} catch (error) {
			if (error instanceof SecureStorageUnavailableError) return null;
			throw error;
		}
		token = signedIn.token;
		setState({ status: "signed-in", user: signedIn.user, offline: false });
		return { status: "signed-in", user: signedIn.user };
	}

	return {
		getState: () => state,
		isSignedIn: () => state.status === "signed-in",

		async recheck() {
			const current = token;
			if (!current) return;
			let result: Awaited<ReturnType<CbphClient["me"]>>;
			try {
				result = await client.me(current);
			} catch {
				result = { status: "unreachable" };
			}
			// A sign-out or a new sign-in while CBPH was answering wins over the answer.
			if (token !== current) return;
			if (result.status === "signed-out") {
				signOutLocally();
			} else if (result.status === "ok") {
				try {
					// A renamed account shows its new name next launch too.
					store.write({ token: current, user: result.user });
				} catch {
					// The saved copy is only a cache of who it is; the sign-in itself is unchanged.
				}
				setState({ status: "signed-in", user: result.user, offline: false });
			} else if (state.status === "signed-in" && !state.offline) {
				setState({ ...state, offline: true });
			}
		},

		async login(email, password) {
			const result = await client.login(email, password);
			if (result.status !== "signed-in") return result;
			return keep(result) ?? { status: "error", code: "storage" };
		},

		sendEmailCode: (challenge) => client.sendEmailCode(challenge),

		async verify(challenge, method, code) {
			const result = await client.verify(challenge, method, code);
			if (result.status !== "signed-in") return result;
			return keep(result) ?? { status: "error", restart: true, code: "storage" };
		},

		async logout() {
			const current = token;
			signOutLocally();
			if (current) await client.logout(current).catch(() => undefined);
		},

		onChange(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},

		projects: () => withToken((current) => client.projects(current)),

		tasks: (projectId) => withToken((current) => client.tasks(current, projectId)),

		uploadRecording: (recording, signal) =>
			withToken((current) => client.uploadRecording(current, recording, signal)),
	};

	/** Runs a call that needs the token. CBPH saying the sign-in ended signs out here too. */
	async function withToken<R extends { ok: true } | { ok: false; code: string }>(
		run: (token: string) => Promise<R>,
	): Promise<R | { ok: false; code: "signed-out" }> {
		const current = token;
		if (!current) return { ok: false, code: "signed-out" };
		const result = await run(current);
		if (!result.ok && result.code === "signed-out" && token === current) signOutLocally();
		return result;
	}
}
