// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { CbphAuthApi, CbphAuthState } from "@/lib/cbph/auth";

// The translator echoes keys, with the email appended where the string takes one.
vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string, vars?: Record<string, string>) =>
		vars?.email ? `${key}:${vars.email}` : key,
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (message: string) => toastError(message) } }));

import { AccountMenu } from "./AccountMenu";

const maya = { id: "u1", name: "Maya", email: "maya@codebrewery.com" };
const signedIn: CbphAuthState = { status: "signed-in", user: maya, offline: false };

function stubApi(state: CbphAuthState, overrides: Partial<CbphAuthApi> = {}) {
	let notify: (next: CbphAuthState) => void = () => undefined;
	const api: CbphAuthApi = {
		getState: vi.fn(async () => state),
		onStateChanged: vi.fn((callback) => {
			notify = callback;
			return () => undefined;
		}),
		login: vi.fn(async () => ({ status: "signed-in" as const, user: maya })),
		sendEmailCode: vi.fn(async () => ({ ok: true as const })),
		verify: vi.fn(async () => ({ status: "signed-in" as const, user: maya })),
		logout: vi.fn(async () => ({ ok: true as const })),
		...overrides,
	};
	(window as unknown as { electronAPI: unknown }).electronAPI = { cbphAuth: api };
	return { api, notify: (next: CbphAuthState) => notify(next) };
}

function renderMenu() {
	return render(
		<TooltipProvider>
			<AccountMenu />
		</TooltipProvider>,
	);
}

afterEach(() => {
	(window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
	toastError.mockClear();
});

describe("AccountMenu", () => {
	it("shows a user icon, and its menu only once clicked", async () => {
		stubApi(signedIn);
		renderMenu();
		const trigger = await screen.findByRole("button", { name: "cbph.account.title" });
		expect(trigger).toHaveAttribute("aria-haspopup", "menu");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();

		fireEvent.click(trigger);
		expect(trigger).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByTestId("cbph-signed-in-as")).toHaveTextContent(
			"cbph.account.signedInAs:maya@codebrewery.com",
		);
		expect(screen.getByRole("menuitem", { name: "cbph.account.signOut" })).toBeInTheDocument();
	});

	it("signs out from the menu, and closes it", async () => {
		const { api } = stubApi(signedIn);
		renderMenu();
		fireEvent.click(await screen.findByRole("button", { name: "cbph.account.title" }));
		await act(async () => {
			fireEvent.click(screen.getByRole("menuitem", { name: "cbph.account.signOut" }));
		});
		expect(api.logout).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(toastError).not.toHaveBeenCalled();
	});

	it("says why when the main process refuses to sign out", async () => {
		stubApi(signedIn, {
			logout: vi.fn(async () => ({ ok: false as const, reason: "unsaved" as const })),
		});
		renderMenu();
		fireEvent.click(await screen.findByRole("button", { name: "cbph.account.title" }));
		await act(async () => {
			fireEvent.click(screen.getByRole("menuitem", { name: "cbph.account.signOut" }));
		});
		expect(toastError).toHaveBeenCalledWith("cbph.account.signOutBlocked.unsaved");
	});

	it("closes on Escape and on a press outside", async () => {
		stubApi(signedIn);
		renderMenu();
		const trigger = await screen.findByRole("button", { name: "cbph.account.title" });

		fireEvent.click(trigger);
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(trigger).toHaveFocus();

		fireEvent.click(trigger);
		fireEvent.mouseDown(document.body);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("shows nothing while signed out, and follows the sign-in state", async () => {
		const { api, notify } = stubApi({ status: "signed-out" });
		renderMenu();
		await waitFor(() => expect(api.getState).toHaveBeenCalled());
		expect(screen.queryByRole("button", { name: "cbph.account.title" })).not.toBeInTheDocument();

		act(() => notify(signedIn));
		expect(screen.getByRole("button", { name: "cbph.account.title" })).toBeInTheDocument();
	});
});
