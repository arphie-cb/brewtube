// BrewTube: the window shown instead of the recording bar until someone signs in with CBPH.
// An ordinary opaque window, like the permissions window: it is a form people type into.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow } from "electron";
import { ASSET_BASE_URL_ARG } from "../windows";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIST = path.join(__dirname, "..", "dist");
const VITE_DEV_SERVER_URL = process.env["VITE_DEV_SERVER_URL"];

export const SIGN_IN_WINDOW_TYPE = "cbph-sign-in";

export function isSignInWindow(win: BrowserWindow): boolean {
	return (
		!win.isDestroyed() && win.webContents.getURL().includes(`windowType=${SIGN_IN_WINDOW_TYPE}`)
	);
}

export function createSignInWindow(): BrowserWindow {
	const win = new BrowserWindow({
		width: 440,
		height: 600,
		resizable: false,
		maximizable: false,
		fullscreenable: false,
		title: "BrewTube",
		backgroundColor: "#0b0c0f",
		show: false,
		webPreferences: {
			preload: path.join(__dirname, "preload.mjs"),
			additionalArguments: [ASSET_BASE_URL_ARG],
			nodeIntegration: false,
			contextIsolation: true,
		},
	});

	win.once("ready-to-show", () => {
		if (process.env["HEADLESS"] !== "true") win.show();
	});

	if (VITE_DEV_SERVER_URL) {
		win.loadURL(`${VITE_DEV_SERVER_URL}?windowType=${SIGN_IN_WINDOW_TYPE}`);
	} else {
		win.loadFile(path.join(RENDERER_DIST, "index.html"), {
			query: { windowType: SIGN_IN_WINDOW_TYPE },
		});
	}
	return win;
}
