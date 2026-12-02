import { describe, expect, it } from "vitest";
import { cbphBaseUrl, DEFAULT_CBPH_URL, DEV_CBPH_URL } from "./cbphConfig";

describe("cbphBaseUrl", () => {
	it("is production CBPH for an installed build, and the local CBPH dev server for a dev build", () => {
		expect(cbphBaseUrl(true, {})).toBe(DEFAULT_CBPH_URL);
		expect(cbphBaseUrl(false, {})).toBe("http://localhost:3000");
		expect(DEV_CBPH_URL).toBe("http://localhost:3000");
		expect(cbphBaseUrl(true, { BREWTUBE_CBPH_URL: "  " })).toBe(DEFAULT_CBPH_URL);
	});

	it("takes another https CBPH from BREWTUBE_CBPH_URL, reduced to its origin, in either build", () => {
		const env = { BREWTUBE_CBPH_URL: "https://staging.hub.codebrewery.com/login" };
		expect(cbphBaseUrl(true, env)).toBe("https://staging.hub.codebrewery.com");
		expect(cbphBaseUrl(false, env)).toBe("https://staging.hub.codebrewery.com");
	});

	it("allows plain http only on this computer", () => {
		expect(cbphBaseUrl(true, { BREWTUBE_CBPH_URL: "http://localhost:3001" })).toBe(
			"http://localhost:3001",
		);
		expect(() => cbphBaseUrl(true, { BREWTUBE_CBPH_URL: "http://hub.codebrewery.com" })).toThrow(
			/https/,
		);
		expect(() => cbphBaseUrl(true, { BREWTUBE_CBPH_URL: "not a url" })).toThrow(/not a URL/);
	});
});
