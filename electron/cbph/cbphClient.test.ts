import { describe, expect, it, vi } from "vitest";
import { createCbphClient, recordingParts } from "./cbphClient";
import type { PostMultipart } from "./multipartUpload";

const BASE = "https://hub.example.test";

function reply(status: number, body?: unknown) {
	return vi.fn<typeof fetch>().mockResolvedValue(
		new Response(body === undefined ? null : JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json" },
		}),
	);
}

const user = { id: "u1", name: "Maya Reyes", email: "maya@codebrewery.com" };

describe("createCbphClient", () => {
	it("posts the email and password as JSON to the app login, and keeps the token it gets back", async () => {
		const fetchImpl = reply(200, { status: "signed_in", token: "tok", expiresAt: "x", user });
		const result = await createCbphClient(`${BASE}/`, fetchImpl).login(
			"maya@codebrewery.com",
			"pw",
		);
		expect(result).toEqual({ status: "signed-in", token: "tok", user });
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe(`${BASE}/api/app/v1/login`);
		expect(init?.method).toBe("POST");
		expect(JSON.parse(String(init?.body))).toEqual({
			email: "maya@codebrewery.com",
			password: "pw",
		});
		expect(init?.redirect).toBe("error");
	});

	it("hands back the second-factor step with the methods the account has", async () => {
		const fetchImpl = reply(200, {
			status: "two_factor",
			challenge: "c1",
			methods: { totp: true, email: false, recovery: true },
			primary: "totp",
		});
		expect(await createCbphClient(BASE, fetchImpl).login("a@x.com", "pw")).toEqual({
			status: "two-factor",
			challenge: "c1",
			methods: { totp: true, email: false, recovery: true },
			primary: "totp",
		});
	});

	it("passes CBPH's own message through on a refusal", async () => {
		const fetchImpl = reply(401, {
			error: "Invalid email or password.",
			code: "invalid_credentials",
		});
		expect(await createCbphClient(BASE, fetchImpl).login("a@x.com", "bad")).toEqual({
			status: "error",
			code: "cbph",
			message: "Invalid email or password.",
		});
	});

	it("says offline when CBPH can't be reached, and server when the answer is garbled", async () => {
		const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
		expect(await createCbphClient(BASE, down).login("a@x.com", "pw")).toEqual({
			status: "error",
			code: "offline",
		});
		expect(await createCbphClient(BASE, reply(502)).login("a@x.com", "pw")).toEqual({
			status: "error",
			code: "server",
		});
	});

	it("sends the second factor, and asks to start again once the challenge is gone", async () => {
		const ok = reply(200, { status: "signed_in", token: "tok", user });
		expect(await createCbphClient(BASE, ok).verify("c1", "totp", "123456")).toEqual({
			status: "signed-in",
			token: "tok",
			user,
		});
		expect(JSON.parse(String(ok.mock.calls[0][1]?.body))).toEqual({
			challenge: "c1",
			method: "totp",
			code: "123456",
		});

		const wrong = reply(401, { error: "That code isn't right. Try again.", code: "invalid_code" });
		expect(await createCbphClient(BASE, wrong).verify("c1", "totp", "1")).toMatchObject({
			status: "error",
			restart: false,
		});
		const expired = reply(401, { error: "Your sign-in expired. Start again.", code: "expired" });
		expect(await createCbphClient(BASE, expired).verify("c1", "totp", "1")).toMatchObject({
			status: "error",
			restart: true,
		});
	});

	it("re-checks a token with a Bearer header, and only a 401 means signed out", async () => {
		const ok = reply(200, { user });
		expect(await createCbphClient(BASE, ok).me("tok")).toEqual({ status: "ok", user });
		expect(new Headers(ok.mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer tok");

		expect(await createCbphClient(BASE, reply(401, { code: "unauthorized" })).me("tok")).toEqual({
			status: "signed-out",
		});
		expect(await createCbphClient(BASE, reply(503)).me("tok")).toEqual({ status: "unreachable" });
		const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
		expect(await createCbphClient(BASE, down).me("tok")).toEqual({ status: "unreachable" });
	});

	it("sends the email-code request for the challenge", async () => {
		const fetchImpl = reply(204);
		expect(await createCbphClient(BASE, fetchImpl).sendEmailCode("c1")).toEqual({ ok: true });
		expect(fetchImpl.mock.calls[0][0]).toBe(`${BASE}/api/app/v1/login/email-code`);
	});
});

describe("createCbphClient, projects and tasks", () => {
	it("lists the projects with the Bearer token, skipping entries it can't read", async () => {
		const fetchImpl = reply(200, {
			projects: [{ id: "p1", reference: "WEB", name: "Client website", client: "Acme" }, { id: 7 }],
		});
		expect(await createCbphClient(BASE, fetchImpl).projects("tok")).toEqual({
			ok: true,
			items: [{ id: "p1", reference: "WEB", name: "Client website", client: "Acme" }],
		});
		expect(fetchImpl.mock.calls[0][0]).toBe(`${BASE}/api/app/v1/projects`);
		expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).get("Authorization")).toBe(
			"Bearer tok",
		);
	});

	it("asks for one project's tasks, with the id made safe for the path", async () => {
		const fetchImpl = reply(200, {
			tasks: [{ id: "t1", reference: "WEB-12", name: "Checkout", status: "Open" }],
		});
		expect(await createCbphClient(BASE, fetchImpl).tasks("tok", "a/b")).toEqual({
			ok: true,
			items: [{ id: "t1", reference: "WEB-12", name: "Checkout", status: "Open" }],
		});
		expect(fetchImpl.mock.calls[0][0]).toBe(`${BASE}/api/app/v1/projects/a%2Fb/tasks`);
	});

	it("tells a 401 (signed out) apart from CBPH's own refusal and from no answer", async () => {
		expect(
			await createCbphClient(BASE, reply(401, { code: "unauthorized" })).projects("tok"),
		).toEqual({
			ok: false,
			code: "signed-out",
		});
		expect(
			await createCbphClient(
				BASE,
				reply(404, { error: "No such project.", code: "not_found" }),
			).tasks("tok", "p9"),
		).toEqual({ ok: false, code: "cbph", message: "No such project." });
		const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
		expect(await createCbphClient(BASE, down).projects("tok")).toEqual({
			ok: false,
			code: "offline",
		});
		expect(await createCbphClient(BASE, reply(200, { nope: true })).projects("tok")).toEqual({
			ok: false,
			code: "server",
		});
	});
});

describe("createCbphClient, uploading a recording", () => {
	const recording = {
		filePath: "/rec/Login_bug.mp4",
		fileName: "Login_bug.mp4",
		contentType: "video/mp4",
		thumbnailPath: "/tmp/thumb.jpg",
		recordedAt: new Date("2026-12-02T09:30:00Z"),
		durationSeconds: 141.6,
		name: "Login page layout bug",
		description: "Open the menu at tablet width.",
		projectId: "3b2f8c1e-9a4d-4f6b-8e2a-1c7d5e9f0a42",
		taskId: "t1",
		idempotencyKey: "6f1c2a9e-4b7d-4e2a-9c1f-2d8e5b7a3c10",
	};
	const URL = `${BASE}/api/app/v1/recordings`;

	/** The streaming poster, answering `status` with `body`. Uploads never touch fetch. */
	function answer(
		status: number,
		body: unknown = null,
		extra: { text?: string; requestId?: string | null } = {},
	) {
		return vi.fn<PostMultipart>().mockResolvedValue({
			status,
			body,
			text: extra.text ?? (body === null ? "" : JSON.stringify(body)),
			requestId: extra.requestId ?? null,
		});
	}
	const upload = (post: PostMultipart, signal?: AbortSignal) => {
		const fetchImpl = vi.fn<typeof fetch>();
		const result = createCbphClient(BASE, fetchImpl, post).uploadRecording(
			"tok",
			recording,
			signal,
		);
		expect(fetchImpl).not.toHaveBeenCalled();
		return result;
	};

	it("posts the parts CBPH expects, with the token and the idempotency key", async () => {
		const post = answer(201, {
			recording: { id: "r1", url: "https://hub.example.test/brewtube/r1" },
		});
		expect(await upload(post)).toEqual({ ok: true, url: "https://hub.example.test/brewtube/r1" });

		const [url, headers, parts] = post.mock.calls[0];
		expect(url).toBe(URL);
		expect(headers).toEqual({
			Accept: "application/json",
			Authorization: "Bearer tok",
			"Idempotency-Key": recording.idempotencyKey,
		});
		expect(parts).toEqual([
			{
				name: "file",
				filePath: "/rec/Login_bug.mp4",
				fileName: "Login_bug.mp4",
				contentType: "video/mp4",
			},
			{
				name: "thumbnail",
				filePath: "/tmp/thumb.jpg",
				fileName: "thumbnail.jpg",
				contentType: "image/jpeg",
			},
			{ name: "recordedAt", value: "2026-12-02T09:30:00.000Z" },
			{ name: "durationSeconds", value: "142" },
			{ name: "name", value: "Login page layout bug" },
			{ name: "description", value: "Open the menu at tablet width." },
			{ name: "projectId", value: recording.projectId },
			{ name: "taskId", value: "t1" },
		]);
	});

	it("leaves out what it doesn't have", () => {
		const names = recordingParts({
			...recording,
			thumbnailPath: null,
			durationSeconds: null,
			description: "",
			projectId: null,
			taskId: null,
		}).map((part) => part.name);
		expect(names).toEqual(["file", "recordedAt", "name"]);
	});

	it("says which request failed and what came back, under CBPH's own message", async () => {
		expect(
			await upload(answer(404, { error: "There's no such address.", code: "not_found" })),
		).toEqual({
			ok: false,
			code: "cbph",
			message: "There's no such address.",
			detail: `POST ${URL} → HTTP 404 (not_found)`,
		});
		expect(await upload(answer(502))).toMatchObject({
			code: "server",
			detail: `POST ${URL} → HTTP 502`,
		});
		const refused = vi
			.fn<PostMultipart>()
			.mockRejectedValue(
				Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:3000"), { code: "ECONNREFUSED" }),
			);
		expect(await upload(refused)).toEqual({
			ok: false,
			code: "offline",
			detail: `POST ${URL} → no answer (connect ECONNREFUSED 127.0.0.1:3000)`,
		});
	});

	it("adds everything else the answer said, for a lead on what went wrong", async () => {
		const invalid = await upload(
			answer(
				400,
				{
					error: "Some fields need fixing.",
					code: "invalid_request",
					fieldErrors: { durationSeconds: "Send the recording's length in seconds." },
					debug: { error_name: "PrismaClientKnownRequestError", error_message: "P2021" },
				},
				{ requestId: "req-42" },
			),
		);
		expect(invalid).toMatchObject({
			detail: [
				`POST ${URL} → HTTP 400 (invalid_request)`,
				"durationSeconds: Send the recording's length in seconds.",
				'debug: {"error_name":"PrismaClientKnownRequestError","error_message":"P2021"}',
				"request id: req-42",
			].join("\n"),
		});

		const page = await upload(
			answer(500, null, {
				text: "<html><head><style>b{}</style></head><body><h1>Internal Server Error</h1><p>Cannot find module 'sharp'</p></body></html>",
			}),
		);
		expect(page).toMatchObject({
			code: "server",
			detail: `POST ${URL} → HTTP 500\nresponse: Internal Server Error Cannot find module 'sharp'`,
		});

		const long = await upload(answer(502, null, { text: "x".repeat(400) }));
		expect((long as { detail: string }).detail.split("\n")[1]).toBe(
			`response: ${"x".repeat(300)}…`,
		);
	});

	it("tells signed out, CBPH's refusal and a stop apart", async () => {
		expect(await upload(answer(401, { code: "unauthorized" }))).toEqual({
			ok: false,
			code: "signed-out",
		});
		expect(
			await upload(answer(413, { error: "That video is too big.", code: "too_large" })),
		).toMatchObject({ ok: false, code: "cbph", message: "That video is too big." });

		const controller = new AbortController();
		const stopped = vi.fn<PostMultipart>().mockImplementation(async () => {
			controller.abort();
			throw new DOMException("The upload was stopped.", "AbortError");
		});
		expect(await upload(stopped, controller.signal)).toEqual({ ok: false, code: "cancelled" });
	});
});
