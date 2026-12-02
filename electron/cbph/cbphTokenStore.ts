// BrewTube: where the CBPH sign-in is kept between launches. The file holds only ciphertext from
// Electron's safeStorage, whose key lives in the OS's secure storage (Keychain on macOS,
// DPAPI/Credential Manager on Windows), so the token is never on disk in the clear.
import fs from "node:fs";
import path from "node:path";
import type { CbphUser } from "../../src/lib/cbph/auth";

export interface SavedSignIn {
	token: string;
	user: CbphUser;
}

/** The slice of Electron's safeStorage this needs, so tests can pass a fake. */
export interface SecretCipher {
	isEncryptionAvailable(): boolean;
	encryptString(plainText: string): Buffer;
	decryptString(encrypted: Buffer): string;
}

export class SecureStorageUnavailableError extends Error {}

export interface CbphTokenStore {
	read(): SavedSignIn | null;
	/** Throws SecureStorageUnavailableError rather than ever writing the token in the clear. */
	write(signIn: SavedSignIn): void;
	clear(): void;
}

function isSavedSignIn(value: unknown): value is SavedSignIn {
	if (typeof value !== "object" || value === null) return false;
	const { token, user } = value as Record<string, unknown>;
	if (typeof token !== "string" || typeof user !== "object" || user === null) return false;
	const { id, name, email } = user as Record<string, unknown>;
	return typeof id === "string" && typeof name === "string" && typeof email === "string";
}

export function createCbphTokenStore(userDataDir: string, cipher: SecretCipher): CbphTokenStore {
	const file = path.join(userDataDir, "cbph-sign-in.bin");

	return {
		read() {
			try {
				if (!cipher.isEncryptionAvailable()) return null;
				const parsed: unknown = JSON.parse(cipher.decryptString(fs.readFileSync(file)));
				return isSavedSignIn(parsed) ? { token: parsed.token, user: parsed.user } : null;
			} catch {
				// Missing, unreadable or from another machine's key: treat as signed out.
				return null;
			}
		},
		write(signIn) {
			if (!cipher.isEncryptionAvailable()) throw new SecureStorageUnavailableError();
			fs.mkdirSync(userDataDir, { recursive: true });
			fs.writeFileSync(file, cipher.encryptString(JSON.stringify(signIn)), { mode: 0o600 });
		},
		clear() {
			fs.rmSync(file, { force: true });
		},
	};
}
