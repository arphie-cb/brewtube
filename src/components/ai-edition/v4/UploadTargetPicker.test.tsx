// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CbphUploadOptionsApi } from "@/lib/cbph/uploadOptions";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string) => key,
}));

import { type UploadTarget, UploadTargetPicker } from "./UploadTargetPicker";

const projects = [
	{ id: "p1", reference: "WEB", name: "Client website", client: "Acme" },
	{ id: "p2", reference: "APP", name: "Mobile app", client: null },
];
const tasks = [
	{ id: "t1", reference: "WEB-12", name: "Checkout button does nothing", status: "Open" },
];

function stubApi(overrides: Partial<CbphUploadOptionsApi> = {}) {
	const api: CbphUploadOptionsApi = {
		projects: vi.fn(async () => ({ ok: true as const, items: projects })),
		tasks: vi.fn(async () => ({ ok: true as const, items: tasks })),
		...overrides,
	};
	(window as unknown as { electronAPI: unknown }).electronAPI = { cbphUploadOptions: api };
	return api;
}

afterEach(() => {
	(window as unknown as { electronAPI?: unknown }).electronAPI = undefined;
});

/** The picker as the Upload page holds it, with what it reported last. */
function Harness({ onChange }: { onChange?: (target: UploadTarget) => void }) {
	const [value, setValue] = useState<UploadTarget>({ projectId: null, taskId: null });
	return (
		<UploadTargetPicker
			value={value}
			onChange={(next) => {
				setValue(next);
				onChange?.(next);
			}}
		/>
	);
}

const projectSelect = () => screen.getByLabelText(/upload\.project/);
const taskSelect = () => screen.getByLabelText(/upload\.task/);

describe("UploadTargetPicker", () => {
	it("lists the person's CBPH projects, and leaves the task closed until one is picked", async () => {
		stubApi();
		render(<Harness />);
		await screen.findByRole("option", { name: "Client website (Acme)" });
		expect(screen.getByRole("option", { name: "Mobile app" })).toBeInTheDocument();
		expect(projectSelect()).toHaveValue("");
		expect(taskSelect()).toBeDisabled();
		expect(screen.getByRole("option", { name: "upload.chooseProjectFirst" })).toBeInTheDocument();
	});

	it("loads the picked project's tasks, and reports the choice", async () => {
		const api = stubApi();
		const onChange = vi.fn();
		render(<Harness onChange={onChange} />);
		await screen.findByRole("option", { name: "Client website (Acme)" });

		fireEvent.change(projectSelect(), { target: { value: "p1" } });
		expect(onChange).toHaveBeenLastCalledWith({ projectId: "p1", taskId: null });
		await screen.findByRole("option", { name: "WEB-12 · Checkout button does nothing" });
		expect(api.tasks).toHaveBeenCalledWith("p1");

		fireEvent.change(taskSelect(), { target: { value: "t1" } });
		expect(onChange).toHaveBeenLastCalledWith({ projectId: "p1", taskId: "t1" });
	});

	it("clears the task when the project changes, and both can go back to none", async () => {
		stubApi();
		const onChange = vi.fn();
		render(<Harness onChange={onChange} />);
		await screen.findByRole("option", { name: "Client website (Acme)" });
		fireEvent.change(projectSelect(), { target: { value: "p1" } });
		await screen.findByRole("option", { name: "WEB-12 · Checkout button does nothing" });
		fireEvent.change(taskSelect(), { target: { value: "t1" } });

		fireEvent.change(projectSelect(), { target: { value: "p2" } });
		expect(onChange).toHaveBeenLastCalledWith({ projectId: "p2", taskId: null });
		fireEvent.change(projectSelect(), { target: { value: "" } });
		expect(onChange).toHaveBeenLastCalledWith({ projectId: null, taskId: null });
		expect(taskSelect()).toBeDisabled();
	});

	it("says when a project has no tasks", async () => {
		stubApi({ tasks: vi.fn(async () => ({ ok: true as const, items: [] })) });
		render(<Harness />);
		await screen.findByRole("option", { name: "Mobile app" });
		fireEvent.change(projectSelect(), { target: { value: "p2" } });
		expect(await screen.findByText("upload.noTasks")).toBeInTheDocument();
	});

	it("never blocks the upload when the projects can't load, and can try again", async () => {
		const api = stubApi({
			projects: vi
				.fn()
				.mockResolvedValueOnce({ ok: false, code: "offline" })
				.mockResolvedValueOnce({ ok: true, items: projects }),
		});
		render(<Harness />);
		expect(await screen.findByRole("alert")).toHaveTextContent("upload.projectsFailed");
		expect(projectSelect()).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: "upload.retry" }));
		await screen.findByRole("option", { name: "Client website (Acme)" });
		expect(api.projects).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
	});

	it("shows CBPH's own message when it refuses a project's tasks", async () => {
		stubApi({
			tasks: vi.fn(async () => ({
				ok: false as const,
				code: "cbph" as const,
				message: "No such project.",
			})),
		});
		render(<Harness />);
		await screen.findByRole("option", { name: "Client website (Acme)" });
		fireEvent.change(projectSelect(), { target: { value: "p1" } });
		expect(await screen.findByRole("alert")).toHaveTextContent("No such project.");
	});
});
