import { describe, expect, it, vi } from "vitest";
import type { CbphAuthState } from "../../src/lib/cbph/auth";
import { createCbphAuth } from "./cbphAuth";
import type { CbphClient, ClientMeResult } from "./cbphClient";
import {
	type CbphTokenStore,
	type SavedSignIn,
	SecureStorageUnavailableError,
} from "./cbphTokenStore";

const maya = { id: "u1", name: "Maya Reyes", email: "maya@codebrewery.com" };

function fakeStore(initial: SavedSignIn | null = null, writable = true) {
	let saved = initial;
	const store: CbphTokenStore & { saved: () => SavedSignIn | null } = {
		read: () => saved,
		write: vi.fn((signIn: SavedSignIn) => {
			if (!writable) throw new SecureStorageUnavailableError();
			saved = signIn;
		}),
		clear: vi.fn(() => {
			saved = null;
		}),
		saved: () => saved,
	};
	return store;
}

function fakeClient(overrides: Partial<CbphClient> = {}): CbphClient {
	return {
		login: vi.fn(async () => ({ status: "signed-in" as const, token: "tok", user: maya })),
		sendEmailCode: vi.fn(async () => ({ ok: true as const })),
		verify: vi.fn(async () => ({ status: "signed-in" as const, token: "tok2", user: maya })),
		me: vi.fn(async () => ({ status: "ok" as const, user: maya })),
		logout: vi.fn(async () => undefined),
		projects: vi.fn(async () => ({ ok: true as const, items: [] })),
		tasks: vi.fn(async () => ({ ok: true as const, items: [] })),
		uploadRecording: vi.fn(async () => ({ ok: true as const, url: null })),
		...overrides,
	};
}

describe("createCbphAuth", () => {
	it("starts signed out with nothing saved", () => {
		const auth = createCbphAuth(fakeClient(), fakeStore());
		expect(auth.getState()).toEqual({ status: "signed-out" });
		expect(auth.isSignedIn()).toBe(false);
	});

	it("trusts a saved sign-in at launch, before CBPH is asked", () => {
		const auth = createCbphAuth(fakeClient(), fakeStore({ token: "tok", user: maya }));
		expect(auth.getState()).toEqual({ status: "signed-in", user: maya, offline: false });
	});

	it("keeps the token in secure storage and tells listeners once signed in", async () => {
		const store = fakeStore();
		const auth = createCbphAuth(fakeClient(), store);
		const seen: CbphAuthState[] = [];
		auth.onChange((state) => seen.push(state));

		expect(await auth.login("maya@codebrewery.com", "pw")).toEqual({
			status: "signed-in",
			user: maya,
		});
		expect(store.saved()).toEqual({ token: "tok", user: maya });
		expect(seen).toEqual([{ status: "signed-in", user: maya, offline: false }]);
	});

	it("never returns the token to the window", async () => {
		const auth = createCbphAuth(fakeClient(), fakeStore());
		expect(JSON.stringify(await auth.login("a@x.com", "pw"))).not.toContain("tok");
		expect(JSON.stringify(await auth.verify("c", "totp", "1"))).not.toContain("tok2");
	});

	it("refuses the sign-in when secure storage is unavailable, rather than keep it in the clear", async () => {
		const auth = createCbphAuth(fakeClient(), fakeStore(null, false));
		expect(await auth.login("a@x.com", "pw")).toEqual({ status: "error", code: "storage" });
		expect(auth.isSignedIn()).toBe(false);
	});

	it("stays signed out through the second-factor step until the code passes", async () => {
		const client = fakeClient({
			login: vi.fn(async () => ({
				status: "two-factor" as const,
				challenge: "c1",
				methods: { totp: true, email: false, recovery: false },
				primary: "totp" as const,
			})),
		});
		const auth = createCbphAuth(client, fakeStore());
		expect((await auth.login("a@x.com", "pw")).status).toBe("two-factor");
		expect(auth.isSignedIn()).toBe(false);
		expect(await auth.verify("c1", "totp", "123456")).toEqual({ status: "signed-in", user: maya });
		expect(auth.isSignedIn()).toBe(true);
	});

	it("signs out when CBPH says the saved sign-in has ended", async () => {
		const store = fakeStore({ token: "tok", user: maya });
		const auth = createCbphAuth(
			fakeClient({ me: vi.fn(async () => ({ status: "signed-out" as const })) }),
			store,
		);
		await auth.recheck();
		expect(auth.getState()).toEqual({ status: "signed-out" });
		expect(store.saved()).toBeNull();
	});

	it("stays signed in, marked offline, when CBPH can't be reached", async () => {
		const auth = createCbphAuth(
			fakeClient({ me: vi.fn(async () => ({ status: "unreachable" as const })) }),
			fakeStore({ token: "tok", user: maya }),
		);
		await auth.recheck();
		expect(auth.getState()).toEqual({ status: "signed-in", user: maya, offline: true });
	});

	it("picks up a renamed account on the re-check", async () => {
		const renamed = { ...maya, name: "Maya R." };
		const store = fakeStore({ token: "tok", user: maya });
		const auth = createCbphAuth(
			fakeClient({ me: vi.fn(async () => ({ status: "ok" as const, user: renamed })) }),
			store,
		);
		await auth.recheck();
		expect(auth.getState()).toEqual({ status: "signed-in", user: renamed, offline: false });
		expect(store.saved()?.user).toEqual(renamed);
	});

	it("lets a sign-out made while CBPH was answering win over the answer", async () => {
		let answer: (value: { status: "ok"; user: typeof maya }) => void = () => undefined;
		const client = fakeClient({
			me: vi.fn(() => new Promise<ClientMeResult>((resolve) => (answer = resolve))),
		});
		const auth = createCbphAuth(client, fakeStore({ token: "tok", user: maya }));
		const recheck = auth.recheck();
		await auth.logout();
		answer({ status: "ok", user: maya });
		await recheck;
		expect(auth.getState()).toEqual({ status: "signed-out" });
	});

	it("forgets the sign-in here even when CBPH can't be told", async () => {
		const store = fakeStore({ token: "tok", user: maya });
		const client = fakeClient({ logout: vi.fn(async () => Promise.reject(new Error("offline"))) });
		const auth = createCbphAuth(client, store);
		await auth.logout();
		expect(client.logout).toHaveBeenCalledWith("tok");
		expect(store.saved()).toBeNull();
		expect(auth.isSignedIn()).toBe(false);
	});
});

describe("createCbphAuth, the Upload page's projects and tasks", () => {
	const project = { id: "p1", reference: "WEB", name: "Client website", client: null };

	it("asks CBPH with the saved token", async () => {
		const client = fakeClient({
			projects: vi.fn(async () => ({ ok: true as const, items: [project] })),
		});
		const auth = createCbphAuth(client, fakeStore({ token: "tok", user: maya }));
		expect(await auth.projects()).toEqual({ ok: true, items: [project] });
		await auth.tasks("p1");
		expect(client.projects).toHaveBeenCalledWith("tok");
		expect(client.tasks).toHaveBeenCalledWith("tok", "p1");
	});

	it("answers signed-out without asking CBPH when nobody is signed in", async () => {
		const client = fakeClient();
		const auth = createCbphAuth(client, fakeStore());
		expect(await auth.projects()).toEqual({ ok: false, code: "signed-out" });
		expect(client.projects).not.toHaveBeenCalled();
	});

	it("signs out here when CBPH says the sign-in ended", async () => {
		const store = fakeStore({ token: "tok", user: maya });
		const auth = createCbphAuth(
			fakeClient({
				tasks: vi.fn(async () => ({ ok: false as const, code: "signed-out" as const })),
			}),
			store,
		);
		await auth.tasks("p1");
		expect(auth.isSignedIn()).toBe(false);
		expect(store.saved()).toBeNull();
	});

	it("stays signed in when CBPH just can't be reached", async () => {
		const auth = createCbphAuth(
			fakeClient({
				projects: vi.fn(async () => ({ ok: false as const, code: "offline" as const })),
			}),
			fakeStore({ token: "tok", user: maya }),
		);
		expect(await auth.projects()).toEqual({ ok: false, code: "offline" });
		expect(auth.isSignedIn()).toBe(true);
	});
});

describe("createCbphAuth, uploads", () => {
	const recording = {
		filePath: "/rec/take.mp4",
		fileName: "take.mp4",
		contentType: "video/mp4",
		thumbnailPath: null,
		recordedAt: new Date("2026-12-02T09:30:00Z"),
		durationSeconds: 142,
		name: "Login bug",
		description: "",
		projectId: null,
		taskId: null,
		idempotencyKey: "k1",
	};

	it("sends the video with the saved token", async () => {
		const client = fakeClient();
		const auth = createCbphAuth(client, fakeStore({ token: "tok", user: maya }));
		expect(await auth.uploadRecording(recording)).toEqual({ ok: true, url: null });
		expect(client.uploadRecording).toHaveBeenCalledWith("tok", recording, undefined);
	});

	it("signs out here when CBPH refuses the upload's sign-in", async () => {
		const store = fakeStore({ token: "tok", user: maya });
		const auth = createCbphAuth(
			fakeClient({
				uploadRecording: vi.fn(async () => ({ ok: false as const, code: "signed-out" as const })),
			}),
			store,
		);
		expect(await auth.uploadRecording(recording)).toEqual({ ok: false, code: "signed-out" });
		expect(auth.isSignedIn()).toBe(false);
	});
});
