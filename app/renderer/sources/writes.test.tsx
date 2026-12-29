import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { setupCoreTests } from "../api/coreTest";
import type { SourceRow, WorkFolder } from "../api/types";
import { useApp } from "../state/store";
import { AnnotationDialog } from "./AnnotationDialog";
import { SeparationDialog } from "./SeparationDialog";
import { TranslationSheet } from "./TranslationSheet";
import { WorkSettingsDialog } from "./WorkSettingsDialog";
import { WorkTypeDialog } from "./WorkTypeDialog";

const callbacks = { onClose: vi.fn(), onDone: vi.fn() };
const { hold, changed } = setupCoreTests();
const A = { id: "A", work: "A", source_type: "", path: "A.mkv" } as SourceRow;
const B = { ...A, id: "B", work: "B", path: "B.mkv" };

it("补录台词的冲突检查不能把上一集的覆盖选项带到下一集", async () => {
  const finish = hold("segments.checkAdd");
  const dialog = (sourceId: string | null) => <AnnotationDialog duration={100} {...callbacks}
    target={sourceId ? { mode: "create-segment", sourceId, start: 1, end: 2, text: sourceId } : null} />;
  const { rerender } = render(dialog("A"));
  fireEvent.click(screen.getByTestId("ann-save"));
  rerender(dialog(null));
  rerender(dialog("B"));
  await finish(0, { conflicts: [{ id: "A", start: 1, end: 2, text: "A" }], canCut: true });
  expect(screen.queryByTestId("seg-overlap")).toBeNull();
  expect((screen.getByTestId("ann-save") as HTMLButtonElement).disabled).toBe(false);
});

it("作品改名完成后仍刷新资料，不关闭另一个作品的设置", async () => {
  const finish = hold("works.rename");
  const onRenamed = vi.fn();
  const dialog = (id: string | null) => <WorkSettingsDialog {...callbacks} onRenamed={onRenamed}
    folder={id ? { id, name: id, sourceType: "", bindPictures: true } as WorkFolder : null} />;
  const { rerender } = render(dialog("A"));
  fireEvent.change(screen.getByTestId("work-settings-name"), { target: { value: "new" } });
  fireEvent.click(screen.getByTestId("work-settings-save"));
  rerender(dialog(null));
  rerender(dialog("B"));
  await finish(0, {});
  expect(onRenamed).toHaveBeenCalledWith("A", "new");
  expect(callbacks.onDone).toHaveBeenCalledOnce();
  expect(callbacks.onClose).not.toHaveBeenCalled();
});

it("一批原素材设置保存中退出后，下一批仍能编辑", async () => {
  const finish = hold("edits.apply");
  const first = render(<WorkTypeDialog rows={[A]} {...callbacks} />);
  fireEvent.click(screen.getByTestId("work-type-work-on").querySelector("input")!);
  fireEvent.change(screen.getByTestId("work-type-work"), { target: { value: "new" } });
  fireEvent.click(screen.getByTestId("work-type-ok"));
  first.unmount();
  render(<WorkTypeDialog rows={[B]} {...callbacks} />);
  await finish(0, { edit_id: "1", changes: [{}] });
  expect(callbacks.onDone).toHaveBeenCalledOnce();
  expect(callbacks.onClose).not.toHaveBeenCalled();
});

it("参考译文导入中退出，回执不能把下一次的预览关掉", async () => {
  const preview = hold("translations.preview");
  const finish = hold("translations.import");
  const first = render(<TranslationSheet sources={[A]} {...callbacks} />);
  await preview(0, [{ sourceId: "A", token: "t", path: "A.srt", manual: false, count: 1 }]);
  fireEvent.click(screen.getByTestId("translations-run"));
  first.unmount();
  render(<TranslationSheet sources={[B]} {...callbacks} />);
  await finish(0, { sourceIds: ["A"] });
  expect(callbacks.onClose).not.toHaveBeenCalled();
});

const input = (assetId: string) => ({ assetId, duration: 20, trackLabel: assetId, scope: "full" as const, selection: null });
const status = { ok: true, models: [{ name: "test", aliases: [], stems: ["vocals"] }] };
it("提交分离后退出，上一集的任务回执不能关闭下一集的模型选择", async () => {
  const settings = hold("settings.list");
  const models = hold("studio.status");
  const finish = hold("separation.submit");
  useApp.setState({ separationRequest: input("A") });
  render(<SeparationDialog />);
  await settings(0, { "studio.vocal_model": { value: "test" } });
  await models(0, status);
  fireEvent.click(screen.getByTestId("sep-submit"));
  act(() => useApp.getState().requestSeparation(null));
  act(() => useApp.getState().requestSeparation(input("B")));
  await finish(0, {});
  expect(useApp.getState().separationRequest?.assetId).toBe("B");
});

it("分离模型列表刷新失败时，不能继续按旧列表提交，重读后可恢复", async () => {
  const settings = hold("settings.list");
  const models = hold("studio.status");
  useApp.setState({ separationRequest: input("A") });
  render(<SeparationDialog />);
  await settings(0, { "studio.vocal_model": { value: "test" } });
  await models(0, status);
  const disabled = () => (screen.getByTestId("sep-submit") as HTMLButtonElement).disabled;
  expect(disabled()).toBe(false);
  changed({ setting: ["studio.app_path"] });
  await models(1, { code: "core-not-ready", args: {} }, false);
  expect(disabled()).toBe(true);
  expect(screen.getByTestId("sep-studio-error")).toBeTruthy();
  changed({ setting: ["studio.app_path"] });
  await models(2, status);
  expect(disabled()).toBe(false);
});
