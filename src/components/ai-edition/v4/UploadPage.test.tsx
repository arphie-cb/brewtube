// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AxcutDocument } from "@/lib/ai-edition/schema";

// The translator echoes keys (and the vars it was given), so assertions name the string shown.
vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string, vars?: Record<string, unknown>) =>
		vars ? `${key} ${JSON.stringify(vars)}` : key,
}));

// Whether the editor holds a video is the clip list's answer; the test document carries it.
vi.mock("../ExportDialog", () => ({
	buildNativeClipList: (doc: { clips: unknown[] }) => doc.clips,
}));

const exportJob = vi.hoisted(() => ({
	start: vi.fn(),
	cancel: vi.fn(),
	progress: ((_fraction: number) => undefined) as (fraction: number) => void,
	finish: ((_path: string | null) => undefined) as (path: string | null) => void,
	fail: ((_error: Error) => undefined) as (error: Error) => void,
}));
vi.mock("./uploadExport", () => ({
	UPLOAD_EXPORT_FPS: 30,
	// 2:22 at 1920 × 1080, at most 150 MB.
	estimateUploadExport: () => ({
		durationSeconds: 142,
		width: 1920,
		height: 1080,
		maxBytes: 150 * 1024 * 1024,
	}),
	startUploadExport: (doc: unknown, onProgress: (fraction: number) => void) => {
		exportJob.start(doc);
		exportJob.progress = onProgress;
		const done = new Promise<string | null>((resolve, reject) => {
			exportJob.finish = resolve;
			exportJob.fail = reject;
		});
		return { done, cancel: exportJob.cancel };
	},
}));

// The project and task picker has its own tests; here it only has to be there.
vi.mock("./UploadTargetPicker", () => ({
	UploadTargetPicker: () => <div data-testid="upload-target-picker" />,
}));

import { formatDuration, UploadPage } from "./UploadPage";

const noop = () => undefined;

function editorDocument(clips: unknown[] = [{ screenPath: "/rec/take.mp4" }]) {
	return { project: { title: "Login bug" }, clips } as unknown as AxcutDocument;
}

function chooseFile(file: File) {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!input) throw new Error("no file input");
	fireEvent.change(input, { target: { files: [file] } });
}

// The main process's side of the upload: resolved by hand, so each test decides CBPH's answer.
const cbph = vi.hoisted(() => ({
	upload: vi.fn(),
	cancel: vi.fn(async () => undefined),
	describe: vi.fn(),
	answer: ((_result: unknown) => undefined) as (result: unknown) => void,
}));

beforeEach(() => {
	exportJob.start.mockClear();
	exportJob.cancel.mockClear();
	cbph.cancel.mockClear();
	cbph.describe.mockReset().mockResolvedValue(null);
	cbph.upload.mockReset().mockImplementation(
		() =>
			new Promise((resolve) => {
				cbph.answer = resolve;
			}),
	);
	Object.assign(window, {
		electronAPI: {
			cbphUpload: { upload: cbph.upload, cancel: cbph.cancel, describe: cbph.describe },
			getPathForFile: (file: File) => `/picked/${file.name}`,
			openExternalUrl: vi.fn(),
		},
	});
});

describe("UploadPage, with a video in the editor", () => {
	it("offers the editor's edited video by default, with the project's title", () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		expect(screen.getByTestId("upload-editor-video")).toHaveTextContent("upload.editorVideo");
		expect(document.querySelector('input[type="file"]')).toBeNull();
		expect(screen.getByRole("textbox", { name: "upload.videoTitle" })).toHaveValue("Login bug");
		expect(screen.getByRole("button", { name: "upload.submit" })).toBeEnabled();
	});

	it("exports the editor's video with a progress bar, then uploads it to CBPH", async () => {
		const doc = editorDocument();
		render(<UploadPage document={doc} onClose={noop} />);
		fireEvent.change(screen.getByRole("textbox", { name: /upload.description/ }), {
			target: { value: "Open the menu." },
		});
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		expect(exportJob.start).toHaveBeenCalledWith(doc);

		act(() => exportJob.progress(0.42));
		expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
		expect(screen.getByRole("button", { name: "upload.submit" })).toBeDisabled();

		await act(async () => exportJob.finish("/rec/Login_bug-20261201-120000.mp4"));
		expect(screen.getByRole("status")).toHaveTextContent("upload.uploading");
		expect(cbph.upload).toHaveBeenCalledWith({
			filePath: "/rec/Login_bug-20261201-120000.mp4",
			name: "Login bug",
			description: "Open the menu.",
			projectId: null,
			taskId: null,
			idempotencyKey: expect.any(String),
		});

		await act(async () => cbph.answer({ ok: true, url: "https://hub.example.test/r/1" }));
		const done = screen.getByRole("status");
		expect(done).toHaveTextContent("upload.uploadedTitle");
		expect(done).toHaveTextContent("upload.uploadedBody");
		fireEvent.click(within(done).getByRole("button", { name: "upload.viewOnCbph" }));
		expect(window.electronAPI.openExternalUrl).toHaveBeenCalledWith("https://hub.example.test/r/1");
	});

	// BrewTube: once the video is up, the form has done its job: only the notice and Close are left.
	it("shows only the uploaded notice and Close once the upload is done", async () => {
		const onClose = vi.fn();
		render(<UploadPage document={editorDocument()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		await act(async () => exportJob.finish("/rec/take-1.mp4"));
		await act(async () => cbph.answer({ ok: true, url: "https://hub.example.test/r/1" }));

		expect(screen.getByRole("status")).toHaveTextContent("upload.uploadedTitle");
		expect(screen.queryByTestId("upload-editor-video")).not.toBeInTheDocument();
		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "upload.submit" })).not.toBeInTheDocument();
		expect(screen.queryByText("upload.subtitle")).not.toBeInTheDocument();

		// The footer's Close, by its text: the dialog's corner ✕ carries the same name.
		fireEvent.click(screen.getByText("actions.close", { selector: "button" }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("says where to find the video when CBPH sends no link, and offers no button", async () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		await act(async () => exportJob.finish("/rec/take-1.mp4"));
		await act(async () => cbph.answer({ ok: true, url: null }));
		const done = screen.getByRole("status");
		expect(done).toHaveTextContent("upload.uploadedTitle");
		expect(done).toHaveTextContent("upload.uploadedBodyNoLink");
		expect(within(done).queryByRole("button")).not.toBeInTheDocument();
	});

	it("retries a failed upload with the same file and key, without exporting again", async () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		await act(async () => exportJob.finish("/rec/take-1.mp4"));
		await act(async () =>
			cbph.answer({
				ok: false,
				code: "cbph",
				message: "Too big.",
				detail: "POST https://hub.example.test/api/app/v1/recordings → HTTP 413 (too_large)",
			}),
		);
		expect(screen.getByRole("alert")).toHaveTextContent("upload.uploadFailed");
		expect(screen.getByRole("alert")).toHaveTextContent("Too big.");
		expect(screen.getByTestId("upload-error-detail")).toHaveTextContent(
			"POST https://hub.example.test/api/app/v1/recordings → HTTP 413 (too_large)",
		);

		await act(async () => fireEvent.click(screen.getByRole("button", { name: "upload.submit" })));
		await act(async () => cbph.answer({ ok: false, code: "offline" }));
		expect(screen.getByRole("alert")).toHaveTextContent("upload.offline");
		expect(screen.queryByTestId("upload-error-detail")).toBeNull();

		expect(exportJob.start).toHaveBeenCalledTimes(1);
		const [first, second] = cbph.upload.mock.calls.map(([request]) => request);
		expect(second.filePath).toBe("/rec/take-1.mp4");
		expect(second.idempotencyKey).toBe(first.idempotencyKey);
	});

	it("stops an upload under way, and is ready to start again", async () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		await act(async () => exportJob.finish("/rec/take-1.mp4"));
		const key = cbph.upload.mock.calls[0][0].idempotencyKey;
		fireEvent.click(screen.getByRole("button", { name: "upload.cancel" }));
		expect(cbph.cancel).toHaveBeenCalledWith(key);
		await act(async () => cbph.answer({ ok: false, code: "cancelled" }));
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByRole("button", { name: "upload.submit" })).toBeEnabled();
	});

	it("cancels the export, and is ready to start again", () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		fireEvent.click(screen.getByRole("button", { name: "upload.cancel" }));
		expect(exportJob.cancel).toHaveBeenCalledTimes(1);
		expect(screen.getByRole("button", { name: "upload.submit" })).toBeEnabled();
	});

	it("says why when the export fails", async () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		await act(async () => exportJob.fail(new Error("disk full")));
		expect(screen.getByRole("alert")).toHaveTextContent("upload.exportFailed");
		expect(screen.getByRole("alert")).toHaveTextContent("disk full");
	});

	it("stops the export when the page is left", () => {
		const { unmount } = render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		unmount();
		expect(exportJob.cancel).toHaveBeenCalledTimes(1);
	});

	it("can upload a different file instead, without exporting", async () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.useOtherFile" }));
		expect(screen.getByRole("button", { name: "upload.submit" })).toBeDisabled();
		chooseFile(new File([new Uint8Array(3 * 1024 * 1024)], "phone.mp4", { type: "video/mp4" }));
		expect(screen.getByTestId("upload-file-name")).toHaveTextContent("phone.mp4 · 3.0 MB");
		// The project's title is kept: it was there before the file was picked.
		expect(screen.getByRole("textbox", { name: "upload.videoTitle" })).toHaveValue("Login bug");

		await act(async () => fireEvent.click(screen.getByRole("button", { name: "upload.submit" })));
		expect(exportJob.start).not.toHaveBeenCalled();
		expect(cbph.upload).toHaveBeenCalledWith(
			expect.objectContaining({ filePath: "/picked/phone.mp4", name: "Login bug" }),
		);
		expect(screen.getByRole("status")).toHaveTextContent("upload.uploading");
		fireEvent.click(screen.getByRole("button", { name: "upload.cancel" }));

		fireEvent.click(screen.getByRole("button", { name: "upload.useEditorVideo" }));
		expect(screen.getByTestId("upload-editor-video")).toBeInTheDocument();
	});
});

describe("UploadPage, with nothing in the editor", () => {
	it("goes straight to choosing a file, and says why", () => {
		render(<UploadPage document={editorDocument([])} onClose={noop} />);
		expect(screen.getByText("upload.noEditorVideo")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "upload.useEditorVideo" })).toBeNull();
		expect(document.querySelector('input[type="file"]')).toHaveAttribute("accept", "video/*");
	});

	it("names an untitled upload after the chosen file", () => {
		render(<UploadPage document={null} onClose={noop} />);
		chooseFile(new File([new Uint8Array(1024)], "checkout-crash.mp4", { type: "video/mp4" }));
		expect(screen.getByRole("textbox", { name: "upload.videoTitle" })).toHaveValue(
			"checkout-crash",
		);
	});
});

describe("UploadPage, as a popup", () => {
	it("is a dialog titled for CBPH", () => {
		render(<UploadPage document={null} onClose={noop} />);
		expect(screen.getByRole("dialog")).toHaveTextContent("upload.title");
	});

	it("closes from Cancel, the close button and Escape", () => {
		const onClose = vi.fn();
		render(<UploadPage document={null} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.cancel" }));
		fireEvent.click(screen.getByRole("button", { name: "actions.close" }));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(3);
	});

	it("keeps a render under way when the click lands beside the card", () => {
		const onClose = vi.fn();
		const { container } = render(<UploadPage document={editorDocument()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		const backdrop = container.ownerDocument.querySelector('[role="dialog"] > [aria-hidden]');
		if (!backdrop) throw new Error("no backdrop");
		fireEvent.click(backdrop);
		expect(onClose).not.toHaveBeenCalled();
	});
});

describe("UploadPage, the video's details", () => {
	it("shows the edited video's length, picture size and most it can weigh before it's rendered", () => {
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		const details = screen.getByTestId("upload-video-details");
		expect(details).toHaveTextContent("2:22");
		expect(details).toHaveTextContent("1920 × 1080");
		expect(details).toHaveTextContent('upload.details.sizeUpTo {"size":"150.0 MB"}');
		expect(details).toHaveTextContent('upload.details.formatEditor {"fps":"30"}');
	});

	it("swaps in the rendered file's real size and length once it exists", async () => {
		cbph.describe.mockResolvedValue({
			sizeBytes: 23.4 * 1024 * 1024,
			durationSeconds: 141.9,
			width: 1920,
			height: 1080,
		});
		render(<UploadPage document={editorDocument()} onClose={noop} />);
		fireEvent.click(screen.getByRole("button", { name: "upload.submit" }));
		await act(async () => exportJob.finish("/rec/take-1.mp4"));
		expect(cbph.describe).toHaveBeenCalledWith("/rec/take-1.mp4");
		const details = screen.getByTestId("upload-video-details");
		expect(details).toHaveTextContent("23.4 MB");
		expect(details).not.toHaveTextContent("upload.details.sizeUpTo");
	});

	it("shows a picked file's size at once, then its length and picture size", async () => {
		cbph.describe.mockResolvedValue({
			sizeBytes: 3 * 1024 * 1024,
			durationSeconds: 65,
			width: 1280,
			height: 720,
		});
		render(<UploadPage document={editorDocument([])} onClose={noop} />);
		await act(async () =>
			chooseFile(new File([new Uint8Array(3 * 1024 * 1024)], "phone.mp4", { type: "video/mp4" })),
		);
		expect(cbph.describe).toHaveBeenCalledWith("/picked/phone.mp4");
		const details = screen.getByTestId("upload-video-details");
		expect(details).toHaveTextContent("3.0 MB");
		expect(details).toHaveTextContent("1:05");
		expect(details).toHaveTextContent("1280 × 720");
	});
});

describe("formatDuration", () => {
	it("writes minutes and seconds, and hours only when there are any", () => {
		expect(formatDuration(42.4)).toBe("0:42");
		expect(formatDuration(725)).toBe("12:05");
		expect(formatDuration(3729)).toBe("1:02:09");
	});
});
