// BrewTube: a multipart/form-data POST that streams files from disk, on Node's http/https.
//
// Not fetch + FormData: undici streams a file-backed Blob from a callback of its own, and when the
// server answers before reading the whole body (a 404, a 413, a refused sign-in) and closes the
// connection, that callback pushes into the closed stream and throws where nothing can catch it,
// which takes the main process down (ERR_INVALID_STATE "ReadableStream is already closed").
// Here every stream and socket error lands on this code, and an early answer is just the answer.
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import https from "node:https";

export type MultipartPart =
	| { name: string; value: string }
	| { name: string; filePath: string; fileName: string; contentType: string };

export interface MultipartReply {
	status: number;
	/** The answer parsed as JSON, or null when it isn't. */
	body: unknown;
	/** The answer as text (up to MAX_REPLY_BYTES): what a non-JSON answer said. */
	text: string;
	/** The server's or proxy's id for this request, to find it in their logs. */
	requestId: string | null;
}

const REQUEST_ID_HEADERS = ["x-request-id", "x-correlation-id", "x-vercel-id", "cf-ray"];

export type PostMultipart = (
	url: string,
	headers: Record<string, string>,
	parts: MultipartPart[],
	signal?: AbortSignal,
) => Promise<MultipartReply>;

/** Answers bigger than this are not an API's JSON; the rest is dropped. */
const MAX_REPLY_BYTES = 1024 * 1024;

const quoted = (text: string) => text.replace(/["\r\n\\]/g, "_");

function partHeader(boundary: string, part: MultipartPart): Buffer {
	const lines = [`--${boundary}`];
	if ("filePath" in part) {
		lines.push(
			`Content-Disposition: form-data; name="${quoted(part.name)}"; filename="${quoted(part.fileName)}"`,
			`Content-Type: ${part.contentType}`,
		);
	} else {
		lines.push(`Content-Disposition: form-data; name="${quoted(part.name)}"`);
	}
	return Buffer.from(`${lines.join("\r\n")}\r\n\r\n`);
}

export const postMultipart: PostMultipart = async (url, headers, parts, signal) => {
	const target = new URL(url);
	const boundary = `----BrewTube${randomBytes(12).toString("hex")}`;
	const CRLF = Buffer.from("\r\n");
	const closing = Buffer.from(`--${boundary}--\r\n`);

	// Every part's bytes up front, so the request carries a Content-Length.
	const pieces: Array<{ header: Buffer; value?: Buffer; filePath?: string; size: number }> = [];
	for (const part of parts) {
		const header = partHeader(boundary, part);
		if ("filePath" in part) {
			const { size } = await stat(part.filePath);
			pieces.push({ header, filePath: part.filePath, size });
		} else {
			const value = Buffer.from(part.value);
			pieces.push({ header, value, size: value.length });
		}
	}
	const length =
		pieces.reduce((sum, p) => sum + p.header.length + p.size + CRLF.length, 0) + closing.length;

	return new Promise<MultipartReply>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException("The upload was stopped.", "AbortError"));
			return;
		}
		let settled = false;
		const settle = (fn: () => void) => {
			if (settled) return;
			settled = true;
			signal?.removeEventListener("abort", onAbort);
			fn();
		};

		const transport = target.protocol === "https:" ? https : http;
		const request = transport.request(target, {
			method: "POST",
			headers: {
				...headers,
				"Content-Type": `multipart/form-data; boundary=${boundary}`,
				"Content-Length": String(length),
			},
		});
		let current: (NodeJS.ReadableStream & { destroy?: () => void }) | null = null;
		const stopSending = () => current?.destroy?.();

		const onAbort = () => {
			stopSending();
			request.destroy();
			settle(() => reject(new DOMException("The upload was stopped.", "AbortError")));
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		request.on("response", (response) => {
			// The answer is what counts, even mid-body: stop sending the rest.
			stopSending();
			const chunks: Buffer[] = [];
			let size = 0;
			response.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size <= MAX_REPLY_BYTES) chunks.push(chunk);
			});
			response.on("error", (error) => settle(() => reject(error)));
			response.on("end", () => {
				const text = Buffer.concat(chunks).toString("utf8");
				let body: unknown = null;
				try {
					body = text ? JSON.parse(text) : null;
				} catch {
					body = null;
				}
				const header = REQUEST_ID_HEADERS.map((name) => response.headers[name]).find(Boolean);
				const requestId = Array.isArray(header) ? header[0] : (header ?? null);
				settle(() => resolve({ status: response.statusCode ?? 0, body, text, requestId }));
			});
		});
		// Refused, reset, DNS… Also EPIPE once the server stopped reading: a no-op if it answered.
		request.on("error", (error) => {
			stopSending();
			settle(() => reject(error));
		});

		// Writes the parts in order, one file at a time, minding backpressure.
		const send = async () => {
			for (const piece of pieces) {
				if (settled || request.destroyed) return;
				request.write(piece.header);
				if (piece.value) {
					request.write(piece.value);
				} else if (piece.filePath) {
					const stream = createReadStream(piece.filePath);
					current = stream;
					for await (const chunk of stream) {
						if (settled || request.destroyed) {
							stream.destroy();
							return;
						}
						if (!request.write(chunk)) {
							await new Promise<void>((done) => {
								const go = () => {
									request.off("drain", go);
									request.off("close", go);
									done();
								};
								request.on("drain", go);
								request.on("close", go);
							});
						}
					}
					current = null;
				}
				request.write(CRLF);
			}
			if (!settled && !request.destroyed) request.end(closing);
		};
		send().catch((error: unknown) => {
			// A file that couldn't be read: the request is half sent, so drop it.
			request.destroy();
			settle(() => reject(error instanceof Error ? error : new Error(String(error))));
		});
	});
};
