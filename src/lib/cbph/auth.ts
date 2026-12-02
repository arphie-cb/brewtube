// BrewTube: signing in with a CBPH account. Only people with a CBPH account can use BrewTube, so
// until someone signs in the app shows the sign-in window and nothing else (electron/cbph).
//
// This is the contract between the main process, which holds the token, and the sign-in window
// and editor, which never see it. The token stays in the main process and in the OS's secure
// storage; the renderer only ever learns who is signed in.

export interface CbphUser {
	id: string;
	name: string;
	email: string;
}

export type CbphAuthState =
	| { status: "signed-out" }
	/** `offline`: CBPH couldn't be reached to re-check the saved sign-in, so it is trusted for now. */
	| { status: "signed-in"; user: CbphUser; offline: boolean };

export type CbphSecondFactorMethod = "totp" | "email" | "recovery";

/**
 * Why a step failed. `offline`, `server` and `storage` are BrewTube's own and are translated by
 * the window; `cbph` carries CBPH's own message (wrong password, locked, and so on).
 */
export type CbphAuthError =
	| { code: "offline" | "server" | "storage" }
	| { code: "cbph"; message: string };

export type CbphLoginResult =
	| { status: "signed-in"; user: CbphUser }
	| {
			status: "two-factor";
			challenge: string;
			methods: Record<CbphSecondFactorMethod, boolean>;
			primary: "totp" | "email" | null;
	  }
	| ({ status: "error" } & CbphAuthError);

export type CbphVerifyResult =
	| { status: "signed-in"; user: CbphUser }
	/** `restart`: the challenge is gone (expired, or too many wrong codes); go back to the password. */
	| ({ status: "error"; restart: boolean } & CbphAuthError);

export type CbphSendCodeResult = { ok: true } | ({ ok: false } & CbphAuthError);

/** `unsaved` / `recording`: signing out would close work in progress, so it was not done. */
export type CbphLogoutResult = { ok: true } | { ok: false; reason: "unsaved" | "recording" };

/** What the preload exposes as `window.electronAPI.cbphAuth`. */
export interface CbphAuthApi {
	getState(): Promise<CbphAuthState>;
	onStateChanged(callback: (state: CbphAuthState) => void): () => void;
	login(email: string, password: string): Promise<CbphLoginResult>;
	sendEmailCode(challenge: string): Promise<CbphSendCodeResult>;
	verify(
		challenge: string,
		method: CbphSecondFactorMethod,
		code: string,
	): Promise<CbphVerifyResult>;
	logout(): Promise<CbphLogoutResult>;
}

export const CBPH_AUTH_CHANNELS = {
	getState: "cbph-auth:get-state",
	stateChanged: "cbph-auth:state-changed",
	login: "cbph-auth:login",
	sendEmailCode: "cbph-auth:send-email-code",
	verify: "cbph-auth:verify",
	logout: "cbph-auth:logout",
} as const;
