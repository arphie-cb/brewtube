// BrewTube: the sign-in window. Only people with a CBPH account can use BrewTube, so this is all
// the app shows until someone signs in; the main process then swaps it for the recording bar
// (electron/main.ts: onCbphAuthChanged). Email and password, then the second factor when the
// account has one. The token never reaches this window.
import { type FormEvent, useState } from "react";
import brewtubeMark from "@/assets/brewtube-mark.png";
import { useScopedT } from "@/contexts/I18nContext";
import type { CbphAuthError, CbphLoginResult, CbphSecondFactorMethod } from "@/lib/cbph/auth";
import styles from "./SignInWindow.module.css";

type TwoFactorStep = Extract<CbphLoginResult, { status: "two-factor" }>;

const METHOD_ORDER: CbphSecondFactorMethod[] = ["totp", "email", "recovery"];

export function SignInWindow() {
	const t = useScopedT("common");
	const api = window.electronAPI?.cbphAuth;
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [twoFactor, setTwoFactor] = useState<TwoFactorStep | null>(null);
	const [method, setMethod] = useState<CbphSecondFactorMethod>("totp");
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [signedIn, setSignedIn] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const describe = (failure: CbphAuthError) =>
		failure.code === "cbph" ? failure.message : t(`cbph.errors.${failure.code}`);

	const run = async (step: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			await step();
		} catch {
			setError(t("cbph.errors.server"));
		} finally {
			setBusy(false);
		}
	};

	const submitPassword = (event: FormEvent) => {
		event.preventDefault();
		if (!api) return;
		void run(async () => {
			const result = await api.login(email.trim(), password);
			if (result.status === "signed-in") {
				setSignedIn(true);
			} else if (result.status === "two-factor") {
				setPassword("");
				setCode("");
				setTwoFactor(result);
				setMethod(result.primary ?? METHOD_ORDER.find((m) => result.methods[m]) ?? "totp");
			} else {
				setError(describe(result));
			}
		});
	};

	const sendEmailCode = () => {
		if (!api || !twoFactor) return;
		void run(async () => {
			const result = await api.sendEmailCode(twoFactor.challenge);
			if (result.ok) setNotice(t("cbph.twoFactor.codeSent"));
			else setError(describe(result));
		});
	};

	const startAgain = () => {
		setTwoFactor(null);
		setCode("");
		setNotice(null);
	};

	const submitCode = (event: FormEvent) => {
		event.preventDefault();
		if (!api || !twoFactor) return;
		void run(async () => {
			const result = await api.verify(twoFactor.challenge, method, code.trim());
			if (result.status === "signed-in") {
				setSignedIn(true);
				return;
			}
			setError(describe(result));
			if (result.restart) startAgain();
		});
	};

	return (
		<main className={styles.window}>
			<div className={styles.panel}>
				<img src={brewtubeMark} alt="" className={styles.mark} draggable={false} />

				{signedIn ? (
					<p className={styles.subtitle} role="status">
						{t("cbph.signIn.signedIn")}
					</p>
				) : twoFactor ? (
					<form className={styles.form} onSubmit={submitCode}>
						<h1 className={styles.title}>{t("cbph.twoFactor.title")}</h1>
						<p className={styles.subtitle}>{t(`cbph.twoFactor.hint.${method}`)}</p>

						{METHOD_ORDER.filter((m) => twoFactor.methods[m]).length > 1 ? (
							<div
								className={styles.methods}
								role="radiogroup"
								aria-label={t("cbph.twoFactor.title")}
							>
								{METHOD_ORDER.filter((m) => twoFactor.methods[m]).map((m) => (
									<button
										key={m}
										type="button"
										role="radio"
										aria-checked={method === m}
										className={styles.method}
										onClick={() => {
											setMethod(m);
											setCode("");
											setNotice(null);
										}}
									>
										{t(`cbph.twoFactor.method.${m}`)}
									</button>
								))}
							</div>
						) : null}

						{method === "email" ? (
							<button
								type="button"
								className={styles.secondary}
								onClick={sendEmailCode}
								disabled={busy}
							>
								{t("cbph.twoFactor.sendCode")}
							</button>
						) : null}

						<label className={styles.field}>
							<span className={styles.label}>{t("cbph.twoFactor.code")}</span>
							<input
								className={styles.input}
								value={code}
								onChange={(event) => setCode(event.target.value)}
								autoComplete="one-time-code"
								inputMode={method === "recovery" ? "text" : "numeric"}
								required
							/>
						</label>

						<Messages error={error} notice={notice} />

						<button type="submit" className={styles.primary} disabled={busy || !code.trim()}>
							{busy ? t("cbph.signIn.working") : t("cbph.twoFactor.verify")}
						</button>
						<button type="button" className={styles.link} onClick={startAgain} disabled={busy}>
							{t("cbph.twoFactor.startAgain")}
						</button>
					</form>
				) : (
					<form className={styles.form} onSubmit={submitPassword}>
						<h1 className={styles.title}>{t("cbph.signIn.title")}</h1>
						<p className={styles.subtitle}>{t("cbph.signIn.subtitle")}</p>

						<label className={styles.field}>
							<span className={styles.label}>{t("cbph.signIn.email")}</span>
							<input
								className={styles.input}
								type="email"
								value={email}
								onChange={(event) => setEmail(event.target.value)}
								autoComplete="username"
								required
							/>
						</label>
						<label className={styles.field}>
							<span className={styles.label}>{t("cbph.signIn.password")}</span>
							<input
								className={styles.input}
								type="password"
								value={password}
								onChange={(event) => setPassword(event.target.value)}
								autoComplete="current-password"
								required
							/>
						</label>

						<Messages error={error} notice={notice} />

						<button
							type="submit"
							className={styles.primary}
							disabled={busy || !email.trim() || !password}
						>
							{busy ? t("cbph.signIn.working") : t("cbph.signIn.submit")}
						</button>
					</form>
				)}
			</div>
		</main>
	);
}

function Messages({ error, notice }: { error: string | null; notice: string | null }) {
	if (error) {
		return (
			<p className={styles.error} role="alert">
				{error}
			</p>
		);
	}
	if (notice) {
		return (
			<p className={styles.notice} role="status">
				{notice}
			</p>
		);
	}
	return null;
}
