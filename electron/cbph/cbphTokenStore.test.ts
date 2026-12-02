import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createCbphTokenStore,
	type SecretCipher,
	SecureStorageUnavailableError,
} from "./cbphTokenStore";

// Stands in for Electron's safeStorage: reversible, and visibly not the plain text.
const cipher = (available = true): SecretCipher => ({
	isEncryptionAvailable: () => available,
	encryptString: (text) =>
		Buffer.from(Buffer.from(text).toString("base64").split("").reverse().join("")),
	decryptString: (data) =>
		Buffer.from(data.toString().split("").reverse().join(""), "base64").toString(),
});

const signIn = {
	token: "secret-token",
	user: { id: "u1", name: "Maya", email: "maya@codebrewery.com" },
};

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "cbph-store-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("createCbphTokenStore", () => {
	it("reads back what it wrote, and never puts the token on disk in the clear", () => {
		const store = createCbphTokenStore(dir, cipher());
		store.write(signIn);
		expect(store.read()).toEqual(signIn);
		const onDisk = fs.readFileSync(path.join(dir, "cbph-sign-in.bin"), "utf8");
		expect(onDisk).not.toContain("secret-token");
	});

	it("refuses to write without secure storage", () => {
		const store = createCbphTokenStore(dir, cipher(false));
		expect(() => store.write(signIn)).toThrow(SecureStorageUnavailableError);
		expect(fs.existsSync(path.join(dir, "cbph-sign-in.bin"))).toBe(false);
	});

	it("reads nothing, signed out, when the file is missing, unreadable or not a sign-in", () => {
		const store = createCbphTokenStore(dir, cipher());
		expect(store.read()).toBeNull();
		fs.writeFileSync(path.join(dir, "cbph-sign-in.bin"), "garbage");
		expect(store.read()).toBeNull();
		fs.writeFileSync(path.join(dir, "cbph-sign-in.bin"), cipher().encryptString('{"token":1}'));
		expect(store.read()).toBeNull();
	});

	it("clears the saved sign-in, and clearing twice is fine", () => {
		const store = createCbphTokenStore(dir, cipher());
		store.write(signIn);
		store.clear();
		store.clear();
		expect(store.read()).toBeNull();
	});
});
