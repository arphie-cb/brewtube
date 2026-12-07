// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import type { AiEditionProjectRecordingsResult } from "@/native/contracts";
import { SessionsPage } from "./SessionsPage";

// The Trash is called the Recycle Bin on Windows: pin the platform rather than inherit the host's.
vi.mock("@/utils/platformUtils", () => ({ getPlatform: () => "darwin" }));

afterEach(cleanup);

const sessions = [
	{ id: "s_one", title: "Login bug", updatedAt: "2026-11-30T10:00:00.000Z", assetCount: 1 },
	{ id: "s_two", title: "Checkout demo", updatedAt: "2026-12-01T10:00:00.000Z", assetCount: 3 },
];

const noRecordings: AiEditionProjectRecordingsResult = {
	success: true,
	count: 0,
	sizeBytes: 0,
	keptFor: [],
	unreadable: 0,
};

function renderPage(
	overrides: {
		recordings?: AiEditionProjectRecordingsResult;
		activeSessionId?: string | null;
		list?: typeof sessions;
	} = {},
) {
	const props = {
		onSelect: vi.fn(),
		onDelete: vi.fn(async () => undefined),
		loadRecordings: vi.fn(async () => overrides.recordings ?? noRecordings),
		onBrowse: vi.fn(),
		onClose: vi.fn(),
		onDeleteSelected: vi.fn(async (_ids: string[]): Promise<string[]> => []),
	};
	render(
		<I18nProvider>
			<SessionsPage
				sessions={overrides.list ?? sessions}
				activeSessionId={overrides.activeSessionId ?? null}
				{...props}
			/>
		</I18nProvider>,
	);
	return props;
}

describe("SessionsPage", () => {
	it("lists every session as a card in a grid, with its file count", () => {
		renderPage();
		const cards = within(screen.getByRole("list")).getAllByRole("listitem");
		expect(cards).toHaveLength(2);
		expect(cards[0]).toHaveTextContent("Login bug");
		expect(cards[0]).toHaveTextContent("1 file");
		expect(cards[1]).toHaveTextContent("Checkout demo");
		expect(cards[1]).toHaveTextContent("3 files");
	});

	// Scoped to the header: each confirming card has a Delete of its own.
	function headerDelete() {
		const header = screen.getByRole("heading", { name: "Sessions" }).parentElement?.parentElement;
		if (!header) throw new Error("no header");
		return within(header).getByRole("button", { name: /^Delete/ });
	}

	it("counts the sessions checked on their cards on the header's Delete", () => {
		const { onSelect } = renderPage();
		expect(headerDelete()).toBeDisabled();

		fireEvent.click(screen.getByRole("checkbox", { name: "Login bug" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Checkout demo" }));
		expect(headerDelete()).toHaveTextContent("Delete (2)");
		// Checking a card doesn't open its session.
		expect(onSelect).not.toHaveBeenCalled();
	});

	it("asks in a popup before deleting the checked sessions", async () => {
		const { onDeleteSelected, onClose } = renderPage();
		fireEvent.click(screen.getByRole("checkbox", { name: "Login bug" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Checkout demo" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Login bug" }));
		fireEvent.click(headerDelete());

		const popup = screen.getByRole("dialog", { name: "Delete 1 session?" });
		expect(onDeleteSelected).not.toHaveBeenCalled();
		fireEvent.click(within(popup).getByRole("button", { name: "Delete" }));

		expect(onDeleteSelected).toHaveBeenCalledWith(["s_two"]);
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: /^Delete/ })).not.toBeInTheDocument(),
		);
		expect(onClose).not.toHaveBeenCalled();
	});

	it("keeps the sessions when the popup is cancelled or escaped", async () => {
		const { onDeleteSelected, onClose } = renderPage();
		fireEvent.click(screen.getByRole("checkbox", { name: "Login bug" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Checkout demo" }));

		fireEvent.click(headerDelete());
		const popup = screen.getByRole("dialog", { name: "Delete 2 sessions?" });
		fireEvent.click(within(popup).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(popup).not.toBeInTheDocument());

		// Escape closes only the popup, not the page under it.
		fireEvent.click(headerDelete());
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: /^Delete/ })).not.toBeInTheDocument(),
		);
		expect(onClose).not.toHaveBeenCalled();
		expect(onDeleteSelected).not.toHaveBeenCalled();
		expect(headerDelete()).toHaveTextContent("Delete (2)");
	});

	it("leaves the sessions it could not delete checked", async () => {
		const { onDeleteSelected } = renderPage();
		onDeleteSelected.mockResolvedValueOnce(["s_one"]);
		fireEvent.click(screen.getByRole("checkbox", { name: "Login bug" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Checkout demo" }));
		fireEvent.click(headerDelete());
		fireEvent.click(
			within(screen.getByRole("dialog", { name: "Delete 2 sessions?" })).getByRole("button", {
				name: "Delete",
			}),
		);
		await waitFor(() => expect(headerDelete()).toHaveTextContent("Delete (1)"));
		expect(screen.getByRole("checkbox", { name: "Login bug" })).toBeChecked();
	});

	it("offers no checkbox on the session open now", () => {
		renderPage({ activeSessionId: "s_one" });
		expect(screen.queryByRole("checkbox", { name: "Login bug" })).not.toBeInTheDocument();
		expect(screen.getByRole("checkbox", { name: "Checkout demo" })).toBeInTheDocument();
	});

	it("opens a session from its card, and leaves the page", () => {
		const { onSelect, onClose } = renderPage();
		fireEvent.click(screen.getByRole("button", { name: /^Checkout demo/ }));
		expect(onSelect).toHaveBeenCalledWith("s_two");
		expect(onClose).toHaveBeenCalled();
	});

	it("marks the session open in the editor", () => {
		renderPage({ activeSessionId: "s_one" });
		expect(screen.getByRole("button", { name: /^Login bug/ })).toHaveAttribute(
			"aria-current",
			"true",
		);
		expect(screen.getByText("Open now")).toBeInTheDocument();
	});

	it("narrows the grid by title", () => {
		renderPage();
		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "check" } });
		expect(within(screen.getByRole("list")).getAllByRole("listitem")).toHaveLength(1);
		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing" } });
		expect(screen.queryByRole("list")).not.toBeInTheDocument();
		expect(screen.getByText(/No sessions match/)).toBeInTheDocument();
	});

	it("says so when there are no sessions at all", () => {
		renderPage({ list: [] });
		expect(screen.getByText(/No sessions yet/)).toBeInTheDocument();
	});

	it("asks before deleting, on the card, and keeps the recordings by default", async () => {
		const { onDelete } = renderPage();
		fireEvent.click(screen.getByRole("button", { name: "Delete session: Login bug" }));
		expect(onDelete).not.toHaveBeenCalled();
		expect(screen.getByText(/Delete this session\?/)).toBeInTheDocument();
		fireEvent.click(within(screen.getByRole("list")).getByRole("button", { name: "Delete" }));
		await waitFor(() => expect(onDelete).toHaveBeenCalledWith("s_one", "keep"));
	});

	it("offers to move the session's own recordings to the Trash", async () => {
		const { onDelete } = renderPage({
			recordings: { ...noRecordings, count: 2, sizeBytes: 24 * 1024 * 1024 },
		});
		fireEvent.click(screen.getByRole("button", { name: "Delete session: Login bug" }));
		fireEvent.click(
			await screen.findByRole("button", { name: /Also move its recordings to the Trash/ }),
		);
		fireEvent.click(within(screen.getByRole("list")).getByRole("button", { name: "Delete" }));
		await waitFor(() => expect(onDelete).toHaveBeenCalledWith("s_one", "trash"));
	});

	it("backs out of a delete with Escape before leaving the page", () => {
		const { onClose, onDelete } = renderPage();
		fireEvent.click(screen.getByRole("button", { name: "Delete session: Login bug" }));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByText(/Delete this session\?/)).not.toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onDelete).not.toHaveBeenCalled();
	});

	it("browses for a saved file and stays on the page", () => {
		const { onBrowse, onClose } = renderPage();
		fireEvent.click(screen.getByRole("button", { name: /Browse files/ }));
		expect(onBrowse).toHaveBeenCalledTimes(1);
		expect(onClose).not.toHaveBeenCalled();
	});

	// The editor's shortcuts stand down while an aria-modal element is on screen (modalGuard):
	// Delete must not reach the timeline hidden under the page.
	it("holds off the editor's shortcuts while it covers the editor", () => {
		renderPage();
		expect(document.querySelector('[aria-modal="true"]')).not.toBeNull();
	});
});
