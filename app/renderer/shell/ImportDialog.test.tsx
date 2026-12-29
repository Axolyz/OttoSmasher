import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupCoreTests } from "../api/coreTest";
import { useJobFeed, useJobs } from "../state/jobs";
import { useApp } from "../state/store";
import { ImportDialog } from "./ImportDialog";

const { request, hold, emit } = setupCoreTests(method => method === "imports.commit" ?
  { created: 1, existing: 0, failed: [], sampleIds: [], sourceIds: [] } : []);
const preview = (work: string) => ({
  suggestedWork: work, videos: 0, existing: 0, importable: 1, conflicts: [], inferredGroups: [],
  unreadable: [], roots: [], total: 1, withPicture: 0, withoutPicture: 1,
});
beforeEach(() => useApp.setState({ core: { state: "ready" } }));
afterEach(() => useJobs.setState([], true));

function Feed({ paths }: { paths: string[] | null }) {
  useJobFeed();
  return <ImportDialog paths={paths} defaultNature="speech" defaultWhole={false} onClose={() => {}} onImported={() => {}} />;
}

it.each(["imports.scan", "imports.preview"])("%s 晚到时，导入的任务和作品必须都属于第二次选择", async method => {
  const scan = hold("imports.scan"), load = hold("imports.preview");
  const { rerender } = render(<Feed paths={["A"]} />);
  const first = { id: "A", status: "succeeded" };
  if (method === "imports.preview") await scan(0, first);
  rerender(<Feed paths={null} />);
  rerender(<Feed paths={["B"]} />);
  await scan(1, { id: "B", status: "succeeded" });
  await load(method === "imports.scan" ? 0 : 1, preview("B"));
  if (method === "imports.scan") {
    await scan(0, first);
    expect(request).not.toHaveBeenCalledWith("imports.preview", { jobId: "A" });
  } else await load(0, preview("A"));
  await act(async () => { fireEvent.click(screen.getByTestId("import-submit")); });
  expect(request).toHaveBeenCalledWith("imports.commit", expect.objectContaining({ jobId: "B", work: "B" }));
});

it("任务先完成再收到扫描回执时，只取一次预览并保留手填作品", async () => {
  const scan = hold("imports.scan"), load = hold("imports.preview");
  render(<Feed paths={["A"]} />);
  fireEvent.change(screen.getByTestId("import-work"), { target: { value: "draft" } });
  emit({ e: "job.updated", d: { id: "A", status: "succeeded", finished_at: "1" } });
  await scan(0, { id: "A", status: "queued" });
  await load(0, preview("A"));
  expect(screen.getByTestId("import-preview")).toBeTruthy();
  expect((screen.getByTestId("import-work") as HTMLInputElement).value).toBe("draft");
  expect(request.mock.calls.filter(([m]) => m === "imports.preview")).toHaveLength(1);
});

it("提交后关窗改选文件，原任务仍刷新列表，不能跳走或关掉新窗口", async () => {
  const scan = hold("imports.scan"), load = hold("imports.preview"), finish = hold("imports.commit");
  const callbacks = { onRefresh: vi.fn(), onImported: vi.fn(), onClose: vi.fn() };
  const dialog = (paths: string[] | null) => <ImportDialog paths={paths} defaultNature="speech" defaultWhole {...callbacks} />;
  const { rerender } = render(dialog(["A"]));
  await scan(0, { id: "A", status: "succeeded" });
  await load(0, preview("A"));
  fireEvent.click(screen.getByTestId("import-submit"));
  fireEvent.click(screen.getByTestId("import-submit"));
  rerender(dialog(null));
  rerender(dialog(["B"]));
  await scan(1, { id: "B", status: "succeeded" });
  await load(1, preview("B"));
  await finish(0, { created: 1, existing: 0, failed: [], sampleIds: ["a"], sourceIds: ["A"] });
  expect(request.mock.calls.filter(([m]) => m === "imports.commit")).toHaveLength(1);
  expect(callbacks.onRefresh).toHaveBeenCalledOnce();
  expect(callbacks.onImported).not.toHaveBeenCalled();
  expect(callbacks.onClose).not.toHaveBeenCalled();
  expect((screen.getByTestId("import-work") as HTMLInputElement).value).toBe("B");
});
