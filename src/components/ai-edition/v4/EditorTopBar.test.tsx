// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";

// The translator echoes keys; assertions read better
// against keys than against prose that drifts with copy edits.
vi.mock("@/contexts/I18nContext", () => ({
	useI18n: () => ({ locale: "en", setLocale: () => undefined }),
	useScopedT: () => (key: string) => key,
}));

// The platform decides whether the chips read Ctrl or ⌘.
const platform = vi.hoisted(() => ({ isMac: false }));
vi.mock("@/contexts/ShortcutsContext", () => ({
	useShortcuts: () => ({ isMac: platform.isMac }),
}));

class StubResizeObserver {
	observe = vi.fn();
	unobserve = vi.fn();
	disconnect = vi.fn();
}
beforeEach(() => {
	platform.isMac = false;
	vi.stubGlobal("ResizeObserver", StubResizeObserver);
});

const { toggleTheme } = vi.hoisted(() => ({ toggleTheme: vi.fn() }));
vi.mock("@/hooks/useTheme", () => ({
	useTheme: () => ({ theme: "dark", toggle: toggleTheme }),
}));

import styles from "./EditorShellV4.module.css";
import { EditorTopBar } from "./EditorTopBar";

const noop = () => undefined;

function renderTopBar(
	state: { canUndo?: boolean; canRedo?: boolean; sessionsOpen?: boolean; canExport?: boolean } = {},
) {
	const onRename = vi.fn();
	const onExport = vi.fn();
	const onShowAbout = vi.fn();
	const onCheckForUpdates = vi.fn();
	const onOpenSettings = vi.fn();
	const onOpenProviderSettings = vi.fn();
	const onNewProject = vi.fn();
	const onOpenProject = vi.fn();
	const onSave = vi.fn();
	const onUpload = vi.fn();
	const onUndo = vi.fn();
	const onRedo = vi.fn();
	render(
		<TooltipProvider>
			<EditorTopBar
				mode="edit"
				onModeChange={noop}
				sessionsOpen={state.sessionsOpen ?? false}
				canExport={state.canExport ?? false}
				canUndo={state.canUndo ?? false}
				canRedo={state.canRedo ?? false}
				chatOpen={false}
				actions={{
					openProject: onOpenProject,
					newProject: onNewProject,
					save: onSave,
					export: onExport,
					upload: onUpload,
					openSettings: onOpenSettings,
					renameProject: onRename,
					toggleChat: noop,
					openProviderSettings: onOpenProviderSettings,
					showAbout: onShowAbout,
					checkForUpdates: onCheckForUpdates,
					undo: onUndo,
					redo: onRedo,
				}}
			/>
		</TooltipProvider>,
	);
	return {
		onRename,
		onExport,
		onShowAbout,
		onCheckForUpdates,
		onOpenSettings,
		onOpenProviderSettings,
		onNewProject,
		onOpenProject,
		onSave,
		onUpload,
		onUndo,
		onRedo,
	};
}

/** The menu reads two separate channels, and they answer different questions: `getAppInfo` for
 *  the version, `canCheckForUpdatesNow` for the full update veto (see EditorTopBar). Neither
 *  exists in jsdom. Returns the cleanup so a stub cannot leak into the next test. */
function stubElectronAPI(info: { version: string; canCheckForUpdates: boolean }) {
	(window as unknown as { electronAPI?: unknown }).electronAPI = {
		getAppInfo: () => Promise.resolve(info),
		canCheckForUpdatesNow: () => Promise.resolve(info.canCheckForUpdates),
	};
	return () => {
		(window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
	};
}

describe("Session name (BrewTube)", () => {
	it("has no field to show or rename the session", () => {
		renderTopBar();
		expect(screen.queryByRole("button", { name: "topbar.renameProject" })).not.toBeInTheDocument();
		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		expect(screen.queryByText("Demo Project")).not.toBeInTheDocument();
	});
});

describe("Upload (BrewTube)", () => {
	it("sits right after Save and opens the upload page", () => {
		const { onUpload } = renderTopBar();
		const upload = screen.getByRole("button", { name: "topbar.upload" });
		expect(upload.previousElementSibling).toBe(
			screen.getByRole("button", { name: "topbar.saveProject" }),
		);
		fireEvent.click(upload);
		expect(onUpload).toHaveBeenCalledTimes(1);
	});

	it("stays available when there is nothing to export: it uploads a file, not the project", () => {
		renderTopBar();
		expect(screen.getByRole("button", { name: "topbar.upload" })).toBeEnabled();
	});
});

describe("AppMenu", () => {
	// BrewTube: the brand is only a logo; the menu hangs off an Options button after Save.
	it("hangs the menu on the Options button, and leaves the brand a static logo", () => {
		renderTopBar();
		const trigger = screen.getByRole("button", { name: "topbar.options" });
		expect(trigger).toHaveAttribute("aria-haspopup", "menu");
		expect(trigger).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		// After New, Save and Upload: the trigger's anchor follows the Upload button.
		expect(trigger.closest("div")?.previousElementSibling).toBe(
			screen.getByRole("button", { name: "topbar.upload" }),
		);

		expect(screen.queryByRole("button", { name: /BrewTube/ })).not.toBeInTheDocument();
		expect(screen.getByText("BrewTube").closest("button")).toBeNull();
	});

	it("keeps the trigger a real button, which is the only thing that makes it clickable", () => {
		// `.topbar button, .topbar input, .topbar select` is the ENTIRE no-drag opt-out in
		// EditorShellV4.module.css. A trigger rendered as a <span> or a <div role="button"> sits
		// on the window-drag region and the OS eats the click — the #180 failure, one control
		// over. Same reason `all: unset` is banned here.
		renderTopBar();
		const trigger = screen.getByRole("button", { name: "topbar.options" });
		expect(trigger.tagName).toBe("BUTTON");
		expect(trigger.getAttribute("style") ?? "").not.toMatch(/all\s*:\s*unset/);
	});

	it("opens on click and offers shortcuts, AI settings and about", () => {
		renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		expect(screen.getByRole("menu")).toBeInTheDocument();
		// Exact names: the translator echoes keys, and both settings rows are labelled with a
		// `…title` key, so a /title/ match would hit two items and pin neither.
		expect(screen.getByRole("menuitem", { name: "title" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: "providerSettings.title" })).toBeInTheDocument();
		expect(screen.getByRole("menuitem", { name: /actions\.about/ })).toBeInTheDocument();
	});

	// Issue #420: the AI dialog used to be openable only from the chat panel, which mounts in
	// Edit mode with the panel expanded. The row is unconditional here — its dialog is mounted
	// in App.tsx, above every mode — so the menu does not lie in Media and Rec.
	it("opens the AI settings dialog and closes behind itself", () => {
		const { onOpenProviderSettings, onOpenSettings } = renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		fireEvent.click(screen.getByRole("menuitem", { name: "providerSettings.title" }));
		expect(onOpenProviderSettings).toHaveBeenCalledTimes(1);
		// Distinct from the shortcuts row above it, which is the dialog it would be confused with.
		expect(onOpenSettings).not.toHaveBeenCalled();
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("routes About to the main process and closes behind itself", () => {
		const { onShowAbout } = renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		fireEvent.click(screen.getByRole("menuitem", { name: /actions\.about/ }));
		expect(onShowAbout).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("offers neither Save Diagnostics nor Star on GitHub", () => {
		renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		expect(
			screen.queryByRole("menuitem", { name: /actions\.saveDiagnostics/ }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("menuitem", { name: /actions\.starOnGithub/ }),
		).not.toBeInTheDocument();
	});

	// BrewTube: New and Save are icons in the bar again, Open is the Open tab; the menu has none.
	it("puts New and Save in the bar, and no file action in the menu", () => {
		const { onNewProject, onSave } = renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.newProject" }));
		expect(onNewProject).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: "topbar.saveProject" }));
		expect(onSave).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		for (const name of ["topbar.newProject", "topbar.openProject", "topbar.saveProject"]) {
			expect(screen.queryByRole("menuitem", { name })).not.toBeInTheDocument();
		}
	});

	// BrewTube: Export is the menu's first row, not a button in the bar.
	it("exports from the menu, and closes behind itself", () => {
		const { onExport } = renderTopBar({ canExport: true });
		expect(screen.queryByRole("button", { name: "topbar.export" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		const row = screen.getAllByRole("menuitem")[0];
		expect(row).toHaveTextContent("topbar.export");
		fireEvent.click(row);
		expect(onExport).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("greys Export out with nothing to export, and keeps the menu open on a click", () => {
		const { onExport } = renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		const row = screen.getByRole("menuitem", { name: "topbar.export" });
		expect(row).toHaveAttribute("aria-disabled", "true");
		fireEvent.click(row);
		expect(onExport).not.toHaveBeenCalled();
		expect(screen.getByRole("menu")).toBeInTheDocument();
	});

	it("switches the theme from the menu", () => {
		toggleTheme.mockClear();
		renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		// Dark now, so the row offers the way out of it.
		fireEvent.click(screen.getByRole("menuitem", { name: "topbar.switchToLightTheme" }));
		expect(toggleTheme).toHaveBeenCalledTimes(1);
	});

	it("unfolds the languages inside the menu and marks the current one", () => {
		renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		const row = screen.getByRole("menuitem", { name: /topbar\.changeLanguage/ });
		expect(row).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(row);
		expect(row).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByRole("menuitemradio", { name: "English" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
	});

	it("closes on Escape and hands focus back to the trigger", () => {
		renderTopBar();
		const trigger = screen.getByRole("button", { name: "topbar.options" });
		fireEvent.click(trigger);
		// Pressed on the first row, where the menu put focus.
		expect(document.activeElement).toHaveAttribute("role", "menuitem");
		fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(trigger).toHaveFocus();
	});

	// A press on the menu's padding or a separator drops focus to <body>, outside the menu, where
	// a listener on the menu itself never heard the key (#1015).
	it("closes on Escape when focus is no longer in the menu", () => {
		renderTopBar();
		const trigger = screen.getByRole("button", { name: "topbar.options" });
		fireEvent.click(trigger);
		act(() => (document.activeElement as HTMLElement).blur());
		fireEvent.keyDown(document.body, { key: "Escape" });
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(trigger).toHaveFocus();
	});

	it("keeps the Escape that closed it from the window's shortcut handlers", () => {
		const onWindowKeyDown = vi.fn();
		window.addEventListener("keydown", onWindowKeyDown);
		try {
			renderTopBar();
			fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
			fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
			expect(onWindowKeyDown).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("keydown", onWindowKeyDown);
		}
	});

	it("hides Check for Updates when the install channel owns updates", async () => {
		// No electronAPI at all in jsdom, which lands on the same branch as a Store/Flathub/Snap
		// build answering false, and as a check refused mid-take: no item, rather than a button
		// that silently does nothing.
		renderTopBar();
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		expect(
			screen.queryByRole("menuitem", { name: /actions\.checkForUpdates/ }),
		).not.toBeInTheDocument();
	});

	it("offers Check for Updates where the app owns its own updates", async () => {
		const restore = stubElectronAPI({ version: "9.9.9", canCheckForUpdates: true });
		try {
			const { onCheckForUpdates } = renderTopBar();
			fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
			const item = await screen.findByRole("menuitem", { name: /actions\.checkForUpdates/ });
			fireEvent.click(item);
			expect(onCheckForUpdates).toHaveBeenCalledTimes(1);
		} finally {
			restore();
		}
	});

	it("shows the running version on the About row, for pasting into a bug report", async () => {
		const restore = stubElectronAPI({ version: "9.9.9", canCheckForUpdates: false });
		try {
			renderTopBar();
			fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
			expect(await screen.findByText("9.9.9")).toBeInTheDocument();
		} finally {
			restore();
		}
	});
});

describe("EditorTopBar responsive affordances and tooltips", () => {
	// The visible text is the label, so a tooltip that repeats it says nothing (and a native
	// `title` on top of it is a second, slower tooltip).
	it("opens the Sessions page from the Open tab, as Open session does", () => {
		const { onOpenProject } = renderTopBar();
		const open = screen.getByRole("tab", { name: "topbar.modes.open" });
		expect(open).toHaveAttribute("aria-selected", "false");
		expect(screen.getByRole("tab", { name: "topbar.modes.edit" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		fireEvent.click(open);
		expect(onOpenProject).toHaveBeenCalledTimes(1);
	});

	it("selects only the Open tab while the Sessions page is up", () => {
		renderTopBar({ sessionsOpen: true });
		const selected = screen
			.getAllByRole("tab")
			.filter((tab) => tab.getAttribute("aria-selected") === "true");
		expect(selected.map((tab) => tab.textContent)).toEqual(["topbar.modes.open"]);
	});

	it("gives the mode tabs no tooltip: their text is the label", () => {
		renderTopBar();
		const tabs = screen.getAllByRole("tab");
		// BrewTube: Open, Edit and Record, no Media.
		expect(tabs.map((tab) => tab.textContent)).toEqual([
			"topbar.modes.open",
			"topbar.modes.edit",
			"topbar.modes.rec",
		]);
		for (const tab of tabs) expect(tab).not.toHaveAttribute("title");
	});

	it("shows no saved / unsaved dot", () => {
		renderTopBar();
		expect(screen.queryByText("topbar.saved")).not.toBeInTheDocument();
		expect(screen.queryByText("topbar.unsaved")).not.toBeInTheDocument();
	});

	it("steps through history from the bar, and says when there is nothing to step to", () => {
		const { onUndo, onRedo } = renderTopBar({ canUndo: true, canRedo: false });
		fireEvent.click(screen.getByRole("button", { name: "fixedActions.undo" }));
		expect(onUndo).toHaveBeenCalledTimes(1);
		const redo = screen.getByRole("button", { name: "fixedActions.redo" });
		// `aria-disabled`, not `disabled`: a natively disabled button takes no pointer events, so
		// its tooltip could never open. It stays reachable, and doing nothing.
		expect(redo).toHaveAttribute("aria-disabled", "true");
		expect(redo).not.toBeDisabled();
		fireEvent.click(redo);
		expect(onRedo).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "fixedActions.undo" })).not.toHaveAttribute(
			"aria-disabled",
		);
	});

	it("gives the icon-only controls no native title", () => {
		renderTopBar();
		// The icon-only controls use the shared tooltip instead.
		for (const name of [
			"topbar.toggleChatPanel",
			"topbar.newProject",
			"topbar.saveProject",
			"topbar.upload",
			"topbar.options",
			"fixedActions.undo",
			"fixedActions.redo",
		]) {
			expect(screen.getByRole("button", { name })).not.toHaveAttribute("title");
		}
	});

	// Every icon-only control names itself in a tooltip; undo and redo also show the key.
	async function tooltipOn(name: string) {
		const control = screen.getByRole("button", { name });
		// A keyboard focus: one the mouse gave opens no tooltip.
		fireEvent.keyDown(window, { key: "Tab" });
		act(() => control.focus());
		const tooltip = await screen.findByRole("tooltip");
		const visible = document.querySelector('[data-slot="tooltip-content"]');
		const result = { text: tooltip.textContent, chip: visible?.querySelector("kbd")?.textContent };
		act(() => control.blur());
		await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
		return result;
	}

	it("shows the live shortcut as a chip on undo and redo, with ⌘ on macOS", async () => {
		renderTopBar({ canUndo: true, canRedo: true });
		expect((await tooltipOn("fixedActions.undo")).chip).toBe("Ctrl + Z");
		// One chip, the first binding: redo is also on Ctrl + Y.
		expect((await tooltipOn("fixedActions.redo")).chip).toBe("Ctrl + Shift + Z");
	});

	it("names Upload in a tooltip, with no shortcut", async () => {
		renderTopBar();
		const upload = await tooltipOn("topbar.upload");
		expect(upload.text).toContain("topbar.upload");
		expect(upload.chip).toBeUndefined();
	});

	it("names New and Save in tooltips, with Ctrl + N and Ctrl + S", async () => {
		renderTopBar();
		const newSession = await tooltipOn("topbar.newProject");
		expect(newSession.text).toContain("topbar.newProject");
		expect(newSession.chip).toBe("Ctrl + N");
		const save = await tooltipOn("topbar.saveProject");
		expect(save.text).toContain("topbar.saveProject");
		expect(save.chip).toBe("Ctrl + S");
	});

	it("reads ⌘ and ⇧ from the platform", async () => {
		platform.isMac = true;
		renderTopBar({ canUndo: true, canRedo: true });
		expect((await tooltipOn("fixedActions.undo")).chip).toBe("⌘ + Z");
		expect((await tooltipOn("fixedActions.redo")).chip).toBe("⌘ + ⇧ + Z");
	});

	it("still opens the undo tooltip when there is nothing to undo", async () => {
		renderTopBar({ canUndo: false, canRedo: false });
		const undo = await tooltipOn("fixedActions.undo");
		expect(undo.text).toContain("fixedActions.undo");
		expect(undo.chip).toBe("Ctrl + Z");
	});

	it("names the chat panel toggle with a noun and no chip", async () => {
		renderTopBar();
		const toggle = await tooltipOn("topbar.toggleChatPanel");
		expect(toggle.text).toBe("topbar.toggleChatPanel");
		expect(toggle.chip).toBeUndefined();
	});

	it("leaves the language to the menu, out of the bar", () => {
		renderTopBar();
		expect(screen.queryByRole("button", { name: "topbar.changeLanguage" })).not.toBeInTheDocument();
	});
});

// jsdom does not lay anything out, so it cannot show a row wrapping. What it can pin is the
// sizing contract that stops it: in French the menu used to settle on its min-width, wrapping
// "Changer de langue" and splitting the version as "2.0.0-" / "rc.8" (#969).
describe("AppMenu sizing (issue #969)", () => {
	const css = readFileSync(path.join(__dirname, "EditorShellV4.module.css"), "utf8");
	const rule = (selector: string) => {
		const body = css.match(new RegExp(`\\n\\.${selector}\\s*\\{([^}]*)\\}`))?.[1];
		expect(body, selector).toBeDefined();
		return body ?? "";
	};

	it("sizes the menu to its widest row", () => {
		expect(rule("appMenu")).toMatch(/^\s*width:\s*max-content;/m);
	});

	it("keeps every row on one line", () => {
		expect(rule("appMenuRow")).toMatch(/white-space:\s*nowrap/);
	});

	it("never squeezes or breaks the trailing value", () => {
		const version = rule("appMenuVersion");
		expect(version).toMatch(/white-space:\s*nowrap/);
		expect(version).toMatch(/flex-shrink:\s*0/);
	});
});

// jsdom has no window manager, so it cannot play the caption click that swallowed the press. What
// it can pin is the mechanism: the rule that drops the bar's drag region exists, and it matches the
// bar exactly while a menu hanging off it is open (#1009).
describe("top bar drag region while a menu is open (issue #1009)", () => {
	const css = readFileSync(path.join(__dirname, "EditorShellV4.module.css"), "utf8");
	const [, condition = "", body = ""] = css.match(/\n\.topbar(:has\([^{]*\))\s*\{([^}]*)\}/) ?? [];

	it("declares the bar no-drag under that condition", () => {
		expect(condition).not.toBe("");
		expect(body).toMatch(/-webkit-app-region:\s*no-drag/);
		expect(body).toMatch(/(^|\s)app-region:\s*no-drag/);
	});

	it("puts the bar under it only while the wordmark menu is open", () => {
		renderTopBar();
		const bar = document.querySelector(`header.${styles.topbar}`) as HTMLElement;
		expect(bar.matches(condition)).toBe(false);
		fireEvent.click(screen.getByRole("button", { name: "topbar.options" }));
		expect(bar.matches(condition)).toBe(true);
		fireEvent.mouseDown(bar);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(bar.matches(condition)).toBe(false);
	});
});

describe("the update button", () => {
	function stubUpdateBadge(initial: { state: "available" | "ready"; version: string } | null) {
		let push: ((badge: typeof initial) => void) | null = null;
		const applyUpdate = vi.fn(() => Promise.resolve());
		(window as unknown as { electronAPI?: unknown }).electronAPI = {
			getAppInfo: () => Promise.resolve({ version: "2.1.2", canCheckForUpdates: true }),
			canCheckForUpdatesNow: () => Promise.resolve(true),
			getUpdateBadge: () => Promise.resolve(initial),
			onUpdateBadgeChanged: (callback: (badge: typeof initial) => void) => {
				push = callback;
				return () => {
					push = null;
				};
			},
			applyUpdate,
		};
		return {
			applyUpdate,
			push: (badge: typeof initial) => act(() => push?.(badge)),
			restore: () => {
				(window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
			},
		};
	}

	it("stays out of the bar while no update waits", async () => {
		const stub = stubUpdateBadge(null);
		try {
			renderTopBar();
			await act(() => Promise.resolve());
			expect(screen.queryByRole("button", { name: /actions\.updateTo/ })).not.toBeInTheDocument();
		} finally {
			stub.restore();
		}
	});

	it("appears once the main process has one ready, and hands the click back to it", async () => {
		const stub = stubUpdateBadge({ state: "ready", version: "2.2.0" });
		try {
			renderTopBar();
			fireEvent.click(await screen.findByRole("button", { name: /actions\.updateTo/ }));
			expect(stub.applyUpdate).toHaveBeenCalledTimes(1);
		} finally {
			stub.restore();
		}
	});

	it("follows a badge the background check pushes after the bar mounted", async () => {
		const stub = stubUpdateBadge(null);
		try {
			renderTopBar();
			await act(() => Promise.resolve());
			stub.push({ state: "available", version: "2.2.0" });
			expect(screen.getByRole("button", { name: /actions\.updateTo/ })).toBeInTheDocument();
			stub.push(null);
			expect(screen.queryByRole("button", { name: /actions\.updateTo/ })).not.toBeInTheDocument();
		} finally {
			stub.restore();
		}
	});
});
