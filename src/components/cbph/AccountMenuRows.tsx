// BrewTube: the CBPH account rows at the foot of the editor's app menu: who is signed in, and
// Sign out. Signing out closes the app's windows for the sign-in window (electron/main.ts), so
// the main process refuses it while a project has unsaved changes or a take is under way.
import { CircleUserRound, LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import styles from "@/components/ai-edition/v4/EditorShellV4.module.css";
import { useScopedT } from "@/contexts/I18nContext";
import type { CbphAuthState } from "@/lib/cbph/auth";

export function AccountMenuRows({ onDone }: { onDone: () => void }) {
	const t = useScopedT("common");
	const [state, setState] = useState<CbphAuthState | null>(null);

	useEffect(() => {
		const api = window.electronAPI?.cbphAuth;
		if (!api) return;
		let live = true;
		void api.getState().then((next) => {
			if (live) setState(next);
		});
		const stop = api.onStateChanged(setState);
		return () => {
			live = false;
			stop();
		};
	}, []);

	if (state?.status !== "signed-in") return null;

	const signOut = async () => {
		onDone();
		const result = await window.electronAPI?.cbphAuth.logout();
		if (result && !result.ok) toast.error(t(`cbph.account.signOutBlocked.${result.reason}`));
	};

	return (
		<>
			<div className={styles.appMenuSep} aria-hidden />
			<div className={styles.appMenuRow} data-testid="cbph-signed-in-as">
				<CircleUserRound size={15} />
				{t("cbph.account.signedInAs", { email: state.user.email })}
			</div>
			<button
				type="button"
				role="menuitem"
				className={styles.appMenuRow}
				onClick={() => void signOut()}
			>
				<LogOut size={15} />
				{t("cbph.account.signOut")}
			</button>
		</>
	);
}
