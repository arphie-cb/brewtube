// BrewTube: the Sessions page, which replaces upstream's Open Project popup (OpenProjectModal in
// Modals.tsx) with a page that lists every session as a card in a grid. It covers the editor
// under the top bar, which stays usable: picking a mode there closes the page.
//
// Deleting works as it does in the popup: the trash icon arms a confirm on that card, which can
// also move the session's recordings to the Trash when no other session uses them.
//
// Kept in its own files, away from upstream OpenScreen's editor code, so upstream updates keep
// merging cleanly.
import { Film, FolderOpen, Search, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { useScopedT } from "@/contexts/I18nContext";
import type {
	AiEditionProjectRecordingsResult,
	AiEditionProjectSummary,
	AiEditionRecordingsDisposal,
} from "@/native/contracts";
import { formatBytes } from "@/utils/formatBytes";
import { getPlatform } from "@/utils/platformUtils";
import { Toggle } from "../RightPanes";
import styles from "./SessionsPage.module.css";

interface SessionsPageProps {
	sessions: AiEditionProjectSummary[];
	activeSessionId: string | null;
	onSelect: (id: string) => void;
	onDelete: (
		id: string,
		recordings: AiEditionRecordingsDisposal,
	) => Promise<{ trashFailed?: boolean } | undefined>;
	/** The recordings deleting `id` could also remove. */
	loadRecordings: (id: string) => Promise<AiEditionProjectRecordingsResult>;
	onBrowse: () => void;
	onClose: () => void;
	/** The header's Delete, once confirmed, with the sessions checked on their cards. Their
	 * recordings are kept. Resolves to the ids it could not delete, which stay checked. */
	onDeleteSelected: (ids: string[]) => Promise<string[]>;
}

export function SessionsPage({
	sessions,
	activeSessionId,
	onSelect,
	onDelete,
	loadRecordings,
	onBrowse,
	onClose,
	onDeleteSelected,
}: SessionsPageProps) {
	const t = useScopedT("editor");
	const tc = useScopedT("common");
	const id = useId();
	const [query, setQuery] = useState("");
	const [confirmId, setConfirmId] = useState<string | null>(null);
	const [recordings, setRecordings] = useState<AiEditionProjectRecordingsResult | null>(null);
	const [trashRecordings, setTrashRecordings] = useState(false);
	const [trashFailed, setTrashFailed] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
	const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
	const [bulkDeleting, setBulkDeleting] = useState(false);
	const armedIdRef = useRef<string | null>(null);
	const recycleBin = getPlatform() === "win32";

	const arm = (sessionId: string | null) => {
		armedIdRef.current = sessionId;
		setConfirmId(sessionId);
		setRecordings(null);
		setTrashRecordings(false);
		setTrashFailed(false);
		// The open session's take is held by the preview: Windows refuses to move it, after its
		// sidecars are already gone. Its recordings are kept, and the card says so.
		if (!sessionId || sessionId === activeSessionId) return;
		void loadRecordings(sessionId)
			.then((result) => {
				if (armedIdRef.current === sessionId && result.success) setRecordings(result);
			})
			// Without the answer the card offers no toggle, and the delete keeps the recordings.
			.catch(() => undefined);
	};

	const confirmDelete = async (sessionId: string) => {
		const disposal: AiEditionRecordingsDisposal = trashFailed
			? "permanent"
			: trashRecordings && recordings && recordings.count > 0
				? "trash"
				: "keep";
		setDeleting(true);
		try {
			const result = await onDelete(sessionId, disposal);
			if (result?.trashFailed) {
				setTrashFailed(true);
				return;
			}
			arm(null);
		} finally {
			setDeleting(false);
		}
	};

	// Escape backs out of a delete first, then out of the page.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			// The bulk-delete popup (Radix) closed itself on this press and marked it handled.
			if (event.defaultPrevented) return;
			if (armedIdRef.current) {
				armedIdRef.current = null;
				setConfirmId(null);
			} else {
				onClose();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [onClose]);

	const open = (sessionId: string) => {
		onSelect(sessionId);
		onClose();
	};

	const toggleChecked = (sessionId: string) => {
		setChecked((prev) => {
			const next = new Set(prev);
			if (next.has(sessionId)) next.delete(sessionId);
			else next.add(sessionId);
			return next;
		});
	};
	// Only sessions that still exist, and never the open one (it has no checkbox): one deleted
	// from its card, or opened meanwhile, drops out of the selection.
	const checkedIds = sessions
		.filter((s) => checked.has(s.id) && s.id !== activeSessionId)
		.map((s) => s.id);

	const confirmBulkDelete = async () => {
		setBulkDeleting(true);
		try {
			const failed = await onDeleteSelected(checkedIds);
			setChecked(new Set(failed));
			setBulkConfirmOpen(false);
		} finally {
			setBulkDeleting(false);
		}
	};

	const needle = query.trim().toLowerCase();
	const shown = needle ? sessions.filter((s) => s.title.toLowerCase().includes(needle)) : sessions;

	return (
		// Modal to the editor's shortcuts (isModalOpen): Delete or Space must not reach the
		// timeline hidden under the page.
		<section
			className={styles.page}
			// Lets the editor tell this page from a real popup (requestProjectDialog).
			data-sessions-page
			role="dialog"
			aria-modal="true"
			aria-labelledby={`${id}-heading`}
		>
			<div className={styles.inner}>
				<div className={styles.header}>
					<div>
						<h1 id={`${id}-heading`} className={styles.heading}>
							{t("sessionsPage.title")}
						</h1>
						<p className={styles.subtitle}>{t("openProjectDialog.subtitle")}</p>
					</div>
					<div className={styles.headerActions}>
						<button
							type="button"
							className={styles.dangerBtn}
							disabled={checkedIds.length === 0}
							onClick={() => setBulkConfirmOpen(true)}
						>
							<Trash2 size={15} aria-hidden />
							{tc("actions.delete")}
							{checkedIds.length > 0 ? ` (${checkedIds.length})` : null}
						</button>
						<button
							type="button"
							className={styles.secondaryBtn}
							// The page stays: the file opens as a session, which then shows in the grid.
							onClick={onBrowse}
						>
							<FolderOpen size={15} aria-hidden />
							{t("openProjectDialog.browseFiles")}
						</button>
					</div>
				</div>

				<label className={styles.search}>
					<Search size={15} aria-hidden className={styles.searchIcon} />
					<input
						type="search"
						autoFocus
						aria-label={t("openProjectDialog.searchPlaceholder")}
						placeholder={t("openProjectDialog.searchPlaceholder")}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						className={styles.searchInput}
					/>
				</label>

				{sessions.length === 0 ? (
					<p className={styles.empty}>{t("sessionsPage.empty")}</p>
				) : shown.length === 0 ? (
					<p className={styles.empty}>{t("openProjectDialog.noMatches", { query })}</p>
				) : (
					<ul className={styles.grid}>
						{shown.map((session) => {
							const isActive = session.id === activeSessionId;
							const isChecked = checked.has(session.id);
							if (session.id === confirmId) {
								return (
									<li key={session.id} className={`${styles.card} ${styles.cardConfirm}`}>
										<span className={styles.cardTitle}>{session.title}</span>
										<p className={styles.confirmText}>
											{trashFailed
												? t(
														recycleBin
															? "openProjectDialog.recycleFailed"
															: "openProjectDialog.trashFailed",
													)
												: recordings && recordings.count > 0
													? t("openProjectDialog.confirmDeleteProject")
													: t("openProjectDialog.confirmDelete")}
										</p>
										{!trashFailed && recordings && recordings.count > 0 ? (
											<div className={styles.confirmToggle}>
												<Toggle
													checked={trashRecordings}
													onChange={setTrashRecordings}
													ariaLabel={t(
														recycleBin
															? "openProjectDialog.alsoRecycle"
															: "openProjectDialog.alsoTrash",
														{ size: formatBytes(recordings.sizeBytes) },
													)}
												/>
												<span>
													{t(
														recycleBin
															? "openProjectDialog.alsoRecycle"
															: "openProjectDialog.alsoTrash",
														{ size: formatBytes(recordings.sizeBytes) },
													)}
												</span>
											</div>
										) : null}
										{!trashFailed && recordings && recordings.keptFor.length > 0 ? (
											<p className={styles.confirmNote}>
												{t("openProjectDialog.recordingsKeptFor", {
													projects: recordings.keptFor.join(", "),
												})}
											</p>
										) : null}
										{!trashFailed && recordings && recordings.unreadable > 0 ? (
											<p className={styles.confirmNote}>
												{t("openProjectDialog.recordingsKeptUnreadable")}
											</p>
										) : null}
										<div className={styles.confirmActions}>
											<button
												type="button"
												className={styles.secondaryBtn}
												onClick={() => arm(null)}
											>
												{tc("actions.cancel")}
											</button>
											<button
												type="button"
												className={styles.dangerBtn}
												disabled={deleting}
												onClick={() => void confirmDelete(session.id)}
											>
												<Trash2 size={14} aria-hidden />
												{trashFailed
													? t("openProjectDialog.deletePermanently")
													: tc("actions.delete")}
											</button>
										</div>
									</li>
								);
							}
							return (
								<li
									key={session.id}
									className={`${styles.card} ${isActive ? styles.cardActive : ""} ${isChecked ? styles.cardChecked : ""}`}
								>
									{/* The open session can't be picked: the preview holds its recordings. */}
									{isActive ? null : (
										<label className={styles.check}>
											<input
												type="checkbox"
												checked={isChecked}
												onChange={() => toggleChecked(session.id)}
												aria-label={session.title}
											/>
										</label>
									)}
									<button
										type="button"
										className={styles.cardOpen}
										aria-current={isActive ? "true" : undefined}
										onClick={() => open(session.id)}
									>
										<span className={styles.thumb} aria-hidden>
											<Film size={28} />
										</span>
										<span className={styles.cardBody}>
											<span className={styles.cardTitle}>{session.title}</span>
											<span className={styles.cardMeta}>
												{session.assetCount === 1
													? t("sessionsPage.oneFile")
													: t("sessionsPage.fileCount", { count: String(session.assetCount) })}
												{" · "}
												{formatWhen(session.updatedAt)}
											</span>
										</span>
									</button>
									{isActive ? (
										<span className={styles.badge}>{t("sessionsPage.current")}</span>
									) : null}
									<button
										type="button"
										className={styles.deleteBtn}
										onClick={() => arm(session.id)}
										title={t("openProjectDialog.deleteProject")}
										aria-label={`${t("openProjectDialog.deleteProject")}: ${session.title}`}
									>
										<Trash2 size={14} aria-hidden />
									</button>
								</li>
							);
						})}
					</ul>
				)}
			</div>

			<Dialog
				open={bulkConfirmOpen}
				onOpenChange={(next) => {
					if (!bulkDeleting) setBulkConfirmOpen(next);
				}}
			>
				<DialogContent className={styles.bulkDialog}>
					<DialogHeader>
						<DialogTitle>
							{checkedIds.length === 1
								? t("sessionsPage.deleteSelectedTitleOne")
								: t("sessionsPage.deleteSelectedTitle", { count: String(checkedIds.length) })}
						</DialogTitle>
						<DialogDescription className={styles.bulkDialogText}>
							{t("sessionsPage.deleteSelectedBody")}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<button
							type="button"
							className={styles.secondaryBtn}
							disabled={bulkDeleting}
							onClick={() => setBulkConfirmOpen(false)}
						>
							{tc("actions.cancel")}
						</button>
						<button
							type="button"
							className={styles.dangerBtn}
							disabled={bulkDeleting || checkedIds.length === 0}
							onClick={() => void confirmBulkDelete()}
						>
							<Trash2 size={14} aria-hidden />
							{tc("actions.delete")}
						</button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</section>
	);
}

function formatWhen(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
