// BrewTube: which CBPH to sign in to.
//  - BREWTUBE_CBPH_URL, when set, wins (staging, or another local port).
//  - Otherwise an installed build signs in to production, and a dev build (`npm run dev`) to the
//    CBPH dev server on this computer (cbhub: `npm run dev`, port 3000), so testing never needs
//    the API deployed anywhere.
// Anything but https is refused, except on this computer, because the password and the token
// travel over it.

export const DEFAULT_CBPH_URL = "https://hub.codebrewery.com";
export const DEV_CBPH_URL = "http://localhost:3000";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function cbphBaseUrl(
	isPackaged: boolean,
	env: Record<string, string | undefined> = process.env,
): string {
	const configured = env.BREWTUBE_CBPH_URL?.trim();
	if (!configured) return isPackaged ? DEFAULT_CBPH_URL : DEV_CBPH_URL;
	let url: URL;
	try {
		url = new URL(configured);
	} catch {
		throw new Error(`BREWTUBE_CBPH_URL is not a URL: ${configured}`);
	}
	const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
	if (url.protocol !== "https:" && !local) {
		throw new Error(`BREWTUBE_CBPH_URL must use https (http only for localhost): ${configured}`);
	}
	return url.origin;
}
