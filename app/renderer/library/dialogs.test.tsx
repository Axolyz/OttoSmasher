import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { setupCoreTests } from "../api/coreTest";
import type { SampleRow } from "../api/types";
import { BatchDialog } from "./BatchDialogs";
import { SaveFilterDialog } from "./FilterDialogs";
import { IndependDialog } from "./IndependDialog";
import { PromoteDialog } from "./PromoteDialog";
import { VideoDialog } from "./VideoDialog";

const { request, hold } = setupCoreTests();
const callbacks = { onClose: vi.fn(), onDone: vi.fn(), onBind: vi.fn() };
const sample = (id: string) => ({ id, name: id, nature: "music", tags: [
  { tag: "X", provenance: "local" }, { tag: "Y", provenance: "local" },
] } as SampleRow);

it("独立化按当前确认的采样排队，不能混入上次打开的采样", async () => {
  const finish = hold("samples.independPlan");
  const dialog = (ids: string[] | null) => <IndependDialog ids={ids} {...callbacks} />;
  const { rerender } = render(dialog(["A"]));
  rerender(dialog(null));
  rerender(dialog(["B"]));
  await finish(1, [{ id: "B", bytes: 200, independent: false }]);
  await finish(0, [{ id: "A", bytes: 100, independent: false }]);
  await act(async () => { fireEvent.click(screen.getByTestId("confirm-ok")); });
  expect(request).toHaveBeenCalledWith("samples.independ", { ids: ["B"] });
});

it("没有画面的采样不会因旧采样的结果而允许导出视频", async () => {
  const finish = hold("visuals.forSample");
  const dialog = (id: string | null) => <VideoDialog req={id ? { sample: sample(id) } : null} {...callbacks} />;
  const { rerender } = render(dialog("A"));
  rerender(dialog(null));
  rerender(dialog("B"));
  await finish(1, { binding: null });
  await finish(0, { binding: { mode: "loop" } });
  expect((screen.getByTestId("video-go") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByTestId("video-bind")).toBeTruthy();
});

const batch = (name: string) => ({
  names: { A: "A" }, unchanged: 0, batch: { ops: [{ id: "A", fields: { name } }] },
  preview: { changes: [{ id: "A", diffs: [{ field: "name", before: "A", after: name }] }] },
});

it("批量编辑在预览途中修改字段，迟到的旧计划不可应用", async () => {
  const finish = hold("samples.batchEdit");
  render(<BatchDialog kind="edit" ids={["A"]} {...callbacks} />);
  const name = screen.getByTestId("batch-name");
  fireEvent.change(name, { target: { value: "first" } });
  fireEvent.click(screen.getByTestId("batch-preview-btn"));
  fireEvent.change(name, { target: { value: "second" } });
  await finish(0, batch("first"));
  expect(screen.queryByTestId("batch-apply")).toBeNull();
  fireEvent.click(screen.getByTestId("batch-preview-btn"));
  await finish(1, batch("second"));
  await act(async () => { fireEvent.click(screen.getByTestId("batch-apply")); });
  expect(request).toHaveBeenCalledWith("edits.apply", { batch: expect.objectContaining(batch("second").batch) });
});

it("区段标签勾选变化时，展示与提交不能沿用旧标签批次", async () => {
  const finish = hold("tags.promoteBatch");
  render(<PromoteDialog sample={sample("A")} {...callbacks} />);
  const plan = { scope: "asset", start: 1, end: 2, batch: { ops: [{ id: "A" }] } };
  await finish(0, plan);
  await finish(1, plan); // 用 Core 给出的默认区间再次校验
  const disabled = () => (screen.getByTestId("promote-apply") as HTMLButtonElement).disabled;
  expect(disabled()).toBe(false);
  fireEvent.click(screen.getByRole("checkbox", { name: "Y" }));
  expect(disabled()).toBe(true);
  expect(screen.queryByTestId("promote-preview")).toBeNull();
  const selected = { ops: [{ id: "A", tags: ["X"] }] };
  await finish(2, { ...plan, batch: selected });
  await act(async () => { fireEvent.click(screen.getByTestId("promote-apply")); });
  expect(request).toHaveBeenCalledWith("edits.apply", { batch: selected });
});

it("筛选器保存中重复回车或关窗重开，不会重复创建或切走新条件", async () => {
  const finish = hold("edits.apply");
  const onSaved = vi.fn();
  const dialog = (isOpen: boolean) => <SaveFilterDialog isOpen={isOpen} filters={[]}
    scope={{ facets: [], expr: "demo" }} onSaved={onSaved} {...callbacks} />;
  const { rerender } = render(dialog(true));
  const name = screen.getByTestId("filter-name");
  fireEvent.change(name, { target: { value: "one" } });
  fireEvent.keyDown(name, { key: "Enter" });
  fireEvent.keyDown(name, { key: "Enter" });
  expect.soft(request.mock.calls.filter(([method]) => method === "edits.apply")).toHaveLength(1);
  rerender(dialog(false));
  rerender(dialog(true));
  fireEvent.change(screen.getByTestId("filter-name"), { target: { value: "two" } });
  await finish(0, { changes: [{ id: "original" }] });
  expect(onSaved).not.toHaveBeenCalled();
  expect(callbacks.onClose).not.toHaveBeenCalled();
  expect((screen.getByTestId("filter-name") as HTMLInputElement).value).toBe("two");
});
