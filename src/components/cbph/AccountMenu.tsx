// BrewTube: the CBPH account, as a user icon at the right end of the editor's top bar. Its menu
// says who is signed in, and offers Sign out. Signing out closes the app's windows for the
// sign-in window (electron/main.ts), so the main process refuses it while a project has unsaved
// changes or a take is under way.
//
// Anchored inline, not portalled, for the reason the Options menu is (EditorTopBar's AppMenu):
// a portalled surface leaves `.topbar`, and with it the no-drag rule that keeps its buttons
// clickable inside the titlebar.
import { CircleUserRound, LogOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import styles from "@/components/ai-edition/v4/EditorShellV4.module.css";
import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import type { CbphAuthState } from "@/lib/cbph/auth";
import { moveMenuFocus } from "@/lib/menuKeyboard";

export function AccountMenu() {
	const t = useScopedT("common");
	const [state, setState] = useState<CbphAuthState | null>(null);
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);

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

	// A press outside closes it; Escape closes it and hands focus back to the icon, as the
	// Options menu does.
	useEffect(() => {
		if (!open) return;
		const onDocMouseDown = (e: MouseEvent) => {
			if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
		};
		const onDocKeyDown = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			setOpen(false);
			triggerRef.current?.focus();
		};
		document.addEventListener("mousedown", onDocMouseDown);
		document.addEventListener("keydown", onDocKeyDown);
		return () => {
			document.removeEventListener("mousedown", onDocMouseDown);
			document.removeEventListener("keydown", onDocKeyDown);
		};
	}, [open]);

	useEffect(() => {
		if (open) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
	}, [open]);

	if (state?.status !== "signed-in") return null;

	const signOut = async () => {
		setOpen(false);
		const result = await window.electronAPI?.cbphAuth.logout();
		if (result && !result.ok) toast.error(t(`cbph.account.signOutBlocked.${result.reason}`));
	};

	return (
		<div ref={ref} className={styles.appMenuAnchor}>
			{/* No tooltip while open: it would sit on top of the menu it names. */}
			<Tooltip content={t("cbph.account.title")} open={open ? false : undefined}>
				<button
					ref={triggerRef}
					type="button"
					className={`${styles.iconBtn}${open ? ` ${styles.on}` : ""}`}
					aria-haspopup="menu"
					aria-expanded={open}
					aria-label={t("cbph.account.title")}
					onClick={() => setOpen((v) => !v)}
				>
					<CircleUserRound size={17} />
				</button>
			</Tooltip>
			{open ? (
				<div
					ref={menuRef}
					className={`${styles.appMenu} ${styles.accountMenu}`}
					role="menu"
					onKeyDown={moveMenuFocus}
				>
					<div className={styles.accountMenuEmail} data-testid="cbph-signed-in-as">
						{t("cbph.account.signedInAs", { email: state.user.email })}
					</div>
					<div className={styles.appMenuSep} aria-hidden />
					<button
						type="button"
						role="menuitem"
						className={styles.appMenuRow}
						onClick={() => void signOut()}
					>
						<LogOut size={15} />
						{t("cbph.account.signOut")}
					</button>
				</div>
			) : null}
		</div>
	);
}
