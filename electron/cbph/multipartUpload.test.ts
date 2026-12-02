import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { postMultipart } from "./multipartUpload";

let dir: string;
let smallFile: string;
let bigFile: string;
let server: http.Server | null = null;

beforeAll(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "brewtube-multipart-"));
	smallFile = path.join(dir, "take.mp4");
	await writeFile(smallFile, "VIDEO-BYTES");
	// Far more than a socket buffer: the server answers long before it could all be sent.
	bigFile = path.join(dir, "big.mp4");
	await writeFile(bigFile, Buffer.alloc(32 * 1024 * 1024, 7));
});
afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});
afterEach(async () => {
	await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
	server = null;
});

async function serve(handler: http.RequestListener): Promise<string> {
	server = http.createServer(handler);
	await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/app/v1/recordings`;
}

describe("postMultipart", () => {
	it("sends the fields and the file as multipart/form-data, with its length", async () => {
		let received = { headers: {} as http.IncomingHttpHeaders, body: "" };
		const url = await serve((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				received = { headers: req.headers, body: Buffer.concat(chunks).toString() };
				res.writeHead(201, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ recording: { id: "r1" } }));
			});
		});

		const reply = await postMultipart(url, { Authorization: "Bearer tok" }, [
			{ name: "file", filePath: smallFile, fileName: "take.mp4", contentType: "video/mp4" },
			{ name: "name", value: "Login bug" },
		]);

		expect(reply).toMatchObject({
			status: 201,
			body: { recording: { id: "r1" } },
			requestId: null,
		});
		expect(received.headers.authorization).toBe("Bearer tok");
		const boundary = String(received.headers["content-type"]).split("boundary=")[1];
		expect(received.headers["content-type"]).toBe(`multipart/form-data; boundary=${boundary}`);
		expect(Number(received.headers["content-length"])).toBe(Buffer.byteLength(received.body));
		expect(received.body).toBe(
			[
				`--${boundary}`,
				'Content-Disposition: form-data; name="file"; filename="take.mp4"',
				"Content-Type: video/mp4",
				"",
				"VIDEO-BYTES",
				`--${boundary}`,
				'Content-Disposition: form-data; name="name"',
				"",
				"Login bug",
				`--${boundary}--`,
				"",
			].join("\r\n"),
		);
	});

	// The crash this module exists for: fetch + FormData threw ERR_INVALID_STATE out of reach
	// and took the main process down when CBPH answered 404 without reading the video.
	it("takes an answer that comes before the body is read, and throws nothing elsewhere", async () => {
		const stray = vi.fn();
		process.on("uncaughtException", stray);
		process.on("unhandledRejection", stray);
		try {
			const url = await serve((_req, res) => {
				res.writeHead(404, { "Content-Type": "application/json", Connection: "close" });
				res.end(JSON.stringify({ error: "There's no such address.", code: "not_found" }));
			});
			const reply = await postMultipart(url, {}, [
				{ name: "file", filePath: bigFile, fileName: "big.mp4", contentType: "video/mp4" },
			]);
			expect(reply).toMatchObject({
				status: 404,
				body: { error: "There's no such address.", code: "not_found" },
			});
			// Let any late socket or stream error surface before judging.
			await new Promise((done) => setTimeout(done, 200));
			expect(stray).not.toHaveBeenCalled();
		} finally {
			process.off("uncaughtException", stray);
			process.off("unhandledRejection", stray);
		}
	});

	it("stops when asked, with an AbortError", async () => {
		const url = await serve(() => {
			// Never answers: the upload only ends by being stopped.
		});
		const controller = new AbortController();
		const pending = postMultipart(
			url,
			{},
			[{ name: "file", filePath: bigFile, fileName: "big.mp4", contentType: "video/mp4" }],
			controller.signal,
		);
		setTimeout(() => controller.abort(), 50);
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		server?.closeAllConnections();
	});

	it("rejects with the socket's error when nothing is listening", async () => {
		const url = await serve(() => undefined);
		await new Promise<void>((done) => server?.close(() => done()));
		server = null;
		await expect(postMultipart(url, {}, [{ name: "name", value: "x" }])).rejects.toMatchObject({
			code: "ECONNREFUSED",
		});
	});

	it("gives a null body when the answer isn't JSON", async () => {
		const url = await serve((req, res) => {
			req.resume();
			req.on("end", () => {
				res.writeHead(502, { "X-Request-Id": "req-7" });
				res.end("<html>Bad gateway</html>");
			});
		});
		expect(await postMultipart(url, {}, [{ name: "name", value: "x" }])).toEqual({
			status: 502,
			body: null,
			text: "<html>Bad gateway</html>",
			requestId: "req-7",
		});
	});
});
