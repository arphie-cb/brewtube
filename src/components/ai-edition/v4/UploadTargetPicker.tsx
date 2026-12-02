// BrewTube: the Upload page's optional CBPH project and task. The projects are the ones the
// signed-in person can see; picking one loads its tasks. Both can stay empty, and a list that
// can't be loaded never blocks the upload: it says so and offers to try again.
import { useCallback, useEffect, useId, useState } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import type { CbphListResult, CbphProject, CbphTask } from "@/lib/cbph/uploadOptions";
import styles from "./UploadPage.module.css";

export interface UploadTarget {
	projectId: string | null;
	taskId: string | null;
}

type ListState<T> =
	| { kind: "loading" }
	| { kind: "ready"; items: T[] }
	| { kind: "failed"; message: string | null };

function failureMessage<T>(result: Extract<CbphListResult<T>, { ok: false }>): string | null {
	return result.code === "cbph" ? result.message : null;
}

export function UploadTargetPicker({
	value,
	onChange,
	disabled,
}: {
	value: UploadTarget;
	onChange: (next: UploadTarget) => void;
	disabled?: boolean;
}) {
	const t = useScopedT("editor");
	const id = useId();
	const [projects, setProjects] = useState<ListState<CbphProject>>({ kind: "loading" });
	const [tasks, setTasks] = useState<ListState<CbphTask> | null>(null);
	const [projectsAttempt, setProjectsAttempt] = useState(0);
	const [tasksAttempt, setTasksAttempt] = useState(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: projectsAttempt is the retry trigger.
	useEffect(() => {
		const api = window.electronAPI?.cbphUploadOptions;
		if (!api) {
			setProjects({ kind: "failed", message: null });
			return;
		}
		let live = true;
		setProjects({ kind: "loading" });
		api
			.projects()
			.then((result) => {
				if (!live) return;
				setProjects(
					result.ok
						? { kind: "ready", items: result.items }
						: { kind: "failed", message: failureMessage(result) },
				);
			})
			.catch(() => live && setProjects({ kind: "failed", message: null }));
		return () => {
			live = false;
		};
	}, [projectsAttempt]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: tasksAttempt is the retry trigger.
	useEffect(() => {
		const api = window.electronAPI?.cbphUploadOptions;
		if (!value.projectId || !api) {
			setTasks(null);
			return;
		}
		let live = true;
		setTasks({ kind: "loading" });
		api
			.tasks(value.projectId)
			.then((result) => {
				if (!live) return;
				setTasks(
					result.ok
						? { kind: "ready", items: result.items }
						: { kind: "failed", message: failureMessage(result) },
				);
			})
			.catch(() => live && setTasks({ kind: "failed", message: null }));
		return () => {
			live = false;
		};
	}, [value.projectId, tasksAttempt]);

	const pickProject = useCallback(
		(projectId: string) => onChange({ projectId: projectId || null, taskId: null }),
		[onChange],
	);

	const projectOptions = projects.kind === "ready" ? projects.items : [];
	const taskOptions = tasks?.kind === "ready" ? tasks.items : [];

	return (
		<div className={styles.columns}>
			<div className={styles.field}>
				<label className={styles.label} htmlFor={`${id}-project`}>
					{t("upload.project")} <span className={styles.optional}>{t("upload.optional")}</span>
				</label>
				<select
					id={`${id}-project`}
					className={styles.input}
					value={value.projectId ?? ""}
					disabled={disabled || projects.kind !== "ready"}
					onChange={(event) => pickProject(event.target.value)}
				>
					<option value="">
						{projects.kind === "loading" ? t("upload.loadingProjects") : t("upload.noProject")}
					</option>
					{projectOptions.map((project) => (
						<option key={project.id} value={project.id}>
							{project.client ? `${project.name} (${project.client})` : project.name}
						</option>
					))}
				</select>
				{projects.kind === "failed" ? (
					<Failure
						message={projects.message ?? t("upload.projectsFailed")}
						retry={() => setProjectsAttempt((n) => n + 1)}
					/>
				) : null}
			</div>

			<div className={styles.field}>
				<label className={styles.label} htmlFor={`${id}-task`}>
					{t("upload.task")} <span className={styles.optional}>{t("upload.optional")}</span>
				</label>
				<select
					id={`${id}-task`}
					className={styles.input}
					value={value.taskId ?? ""}
					disabled={disabled || !value.projectId || tasks?.kind !== "ready"}
					onChange={(event) =>
						onChange({ projectId: value.projectId, taskId: event.target.value || null })
					}
				>
					<option value="">
						{!value.projectId
							? t("upload.chooseProjectFirst")
							: tasks?.kind === "loading"
								? t("upload.loadingTasks")
								: t("upload.noTask")}
					</option>
					{taskOptions.map((task) => (
						<option key={task.id} value={task.id}>
							{task.reference ? `${task.reference} · ${task.name}` : task.name}
						</option>
					))}
				</select>
				{tasks?.kind === "ready" && tasks.items.length === 0 ? (
					<p className={styles.hint}>{t("upload.noTasks")}</p>
				) : null}
				{tasks?.kind === "failed" ? (
					<Failure
						message={tasks.message ?? t("upload.tasksFailed")}
						retry={() => setTasksAttempt((n) => n + 1)}
					/>
				) : null}
			</div>
		</div>
	);
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
	const t = useScopedT("editor");
	return (
		<p className={styles.hint} role="alert">
			{message}{" "}
			<button type="button" className={styles.linkBtn} onClick={retry}>
				{t("upload.retry")}
			</button>
		</p>
	);
}
