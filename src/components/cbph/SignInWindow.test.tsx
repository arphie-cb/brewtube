// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CbphAuthApi } from "@/lib/cbph/auth";

// The translator echoes keys, so assertions name the string the window shows, not its wording.
vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string) => key,
}));

import { SignInWindow } from "./SignInWindow";

const maya = { id: "u1", name: "Maya", email: "maya@codebrewery.com" };

function stubApi(overrides: Partial<CbphAuthApi>) {
	const api: CbphAuthApi = {
		getState: vi.fn(async () => ({ status: "signed-out" as const })),
		onStateChanged: vi.fn(() => () => undefined),
		login: vi.fn(async () => ({ status: "signed-in" as const, user: maya })),
		sendEmailCode: vi.fn(async () => ({ ok: true as const })),
		verify: vi.fn(async () => ({ status: "signed-in" as const, user: maya })),
		logout: vi.fn(async () => ({ ok: true as const })),
		...overrides,
	};
	(window as unknown as { electronAPI: unknown }).electronAPI = { cbphAuth: api };
	return api;
}

afterEach(() => {
	(window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
});

function signIn(email = "maya@codebrewery.com", password = "pw") {
	fireEvent.change(screen.getByLabelText("cbph.signIn.email"), { target: { value: email } });
	fireEvent.change(screen.getByLabelText("cbph.signIn.password"), { target: { value: password } });
	fireEvent.click(screen.getByRole("button", { name: "cbph.signIn.submit" }));
}

const twoFactor = {
	status: "two-factor" as const,
	challenge: "c1",
	methods: { totp: true, email: true, recovery: true },
	primary: "totp" as const,
};

describe("SignInWindow", () => {
	it("keeps Sign in disabled until both fields are filled", () => {
		stubApi({});
		render(<SignInWindow />);
		expect(screen.getByRole("button", { name: "cbph.signIn.submit" })).toBeDisabled();
		fireEvent.change(screen.getByLabelText("cbph.signIn.email"), { target: { value: "a@x.com" } });
		fireEvent.change(screen.getByLabelText("cbph.signIn.password"), { target: { value: "pw" } });
		expect(screen.getByRole("button", { name: "cbph.signIn.submit" })).toBeEnabled();
	});

	it("signs in with the trimmed email, and says so while the app swaps windows", async () => {
		const api = stubApi({});
		render(<SignInWindow />);
		signIn("  maya@codebrewery.com ");
		expect(await screen.findByText("cbph.signIn.signedIn")).toBeInTheDocument();
		expect(api.login).toHaveBeenCalledWith("maya@codebrewery.com", "pw");
	});

	it("shows CBPH's own message when it refuses, and BrewTube's when it can't be reached", async () => {
		const api = stubApi({
			login: vi
				.fn()
				.mockResolvedValueOnce({
					status: "error",
					code: "cbph",
					message: "Invalid email or password.",
				})
				.mockResolvedValueOnce({ status: "error", code: "offline" }),
		});
		render(<SignInWindow />);
		signIn();
		expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password.");
		fireEvent.click(screen.getByRole("button", { name: "cbph.signIn.submit" }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("cbph.errors.offline"));
		expect(api.login).toHaveBeenCalledTimes(2);
	});

	it("asks for the second factor, starting on the account's primary method", async () => {
		const api = stubApi({ login: vi.fn(async () => twoFactor) });
		render(<SignInWindow />);
		signIn();
		expect(await screen.findByText("cbph.twoFactor.title")).toBeInTheDocument();
		expect(screen.getByRole("radio", { name: "cbph.twoFactor.method.totp" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		fireEvent.change(screen.getByLabelText("cbph.twoFactor.code"), {
			target: { value: " 123456 " },
		});
		fireEvent.click(screen.getByRole("button", { name: "cbph.twoFactor.verify" }));
		expect(await screen.findByText("cbph.signIn.signedIn")).toBeInTheDocument();
		expect(api.verify).toHaveBeenCalledWith("c1", "totp", "123456");
	});

	it("emails a code on request when the email method is picked", async () => {
		const api = stubApi({ login: vi.fn(async () => twoFactor) });
		render(<SignInWindow />);
		signIn();
		fireEvent.click(await screen.findByRole("radio", { name: "cbph.twoFactor.method.email" }));
		fireEvent.click(screen.getByRole("button", { name: "cbph.twoFactor.sendCode" }));
		expect(await screen.findByText("cbph.twoFactor.codeSent")).toBeInTheDocument();
		expect(api.sendEmailCode).toHaveBeenCalledWith("c1");
	});

	it("goes back to the password when the challenge has expired", async () => {
		stubApi({
			login: vi.fn(async () => twoFactor),
			verify: vi.fn(async () => ({
				status: "error" as const,
				restart: true,
				code: "cbph" as const,
				message: "Your sign-in expired. Start again.",
			})),
		});
		render(<SignInWindow />);
		signIn();
		fireEvent.change(await screen.findByLabelText("cbph.twoFactor.code"), {
			target: { value: "1" },
		});
		fireEvent.click(screen.getByRole("button", { name: "cbph.twoFactor.verify" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Your sign-in expired. Start again.",
		);
		expect(screen.getByLabelText("cbph.signIn.password")).toBeInTheDocument();
	});
});
