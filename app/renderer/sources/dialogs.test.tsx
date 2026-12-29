import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { setupCoreTests } from "../api/coreTest";
import type { SourceRow } from "../api/types";
import { useApp } from "../state/store";
import { OpedDialog } from "./OpedDialog";
import { NewSamplesSheet } from "./NewSamplesSheet";
import { ReimportDialog } from "./ReimportDialog";
import { DeleteDialog, InputSettingsDialog, RelocateDialog } from "./SourceDialogs";
import { SeparatedVocalDialog } from "./SeparatedVocalDialog";
import { SubtitleClearDialog } from "./SubtitleClearDialog";
import { SubtitleBatchSheet } from "./SubtitleImportSheet";
import { TracksDialog } from "./TracksDialog";
import { MatchPicturesDialog, VisualDialog } from "./VisualDialog";

const source = (id: string) => ({ id, duration: 120, path: id + ".mkv", subtitle_path: id + ".srt" } as SourceRow);
const A = source("A"), B = source("B");
const callbacks = { onClose: vi.fn(), onDone: vi.fn() };
const markers = { "subtitle.oped_start": { value: [] }, "subtitle.oped_end": { value: [] } };
const { request, hold, changed } = setupCoreTests(method =>
  method === "settings.list" ? markers : method === "sources.get" ? { streams: [] } : method === "samples.list" ? { rows: [] } : []);

const oped = (start: number) => [{ id: "op-" + start, kind: "OP", via: "mark", start, end: start + 1 }];
const tracks = (...ids: string[]) => ({
  defaults: {}, tracks: ids.map(id => ({ id, roles: [], origin: "separation", production: { model: "Track-" + id } })),
});
const pictures = (id: string) => [{ sourceId: id, picture: id + ".png", kind: "image", conflicts: [], hasBinding: false }];

it("OP/ED 连点同一区间只请求一次，不挡住另一行，失败可重试", async () => {
  const read = hold("oped.list");
  const finish = hold("oped.delete");
  render(<OpedDialog source={A} canPreview={false} {...callbacks} />);
  await read(0, [...oped(11), ...oped(22)]);
  const remove = (i: number) => fireEvent.click(screen.getAllByTestId("oped-row")[i]!.querySelector("button")!);
  const deletes = () => request.mock.calls.filter(([method]) => method === "oped.delete").map(([, p]) => p);
  remove(0);
  remove(0);
  remove(1);
  expect(deletes()).toEqual([{ id: "op-11" }, { id: "op-22" }]);
  await finish(0, { code: "oped-not-found", args: {} }, false);
  remove(0);
  expect(deletes()).toEqual([{ id: "op-11" }, { id: "op-22" }, { id: "op-11" }]);
  await finish(1, {});
  await finish(2, {});
});

it("OP/ED 切换原素材，等新列表时不能删除上一集的区间", async () => {
  const finish = hold("oped.list");
  const dialog = (row: SourceRow | null) => <OpedDialog source={row} canPreview={false} {...callbacks} />;
  const { rerender } = render(dialog(A));
  await finish(0, oped(11));
  expect(screen.getByTestId("oped-row").textContent).toContain("11.000");
  rerender(dialog(null));
  rerender(dialog(B));
  expect(screen.queryByTestId("oped-row")).toBeNull();
  await finish(1, oped(22));
  expect(screen.getByTestId("oped-row").textContent).toContain("22.000");
});

it("同一集两次刷新倒序返回，不能让已删除的区间重新出现", async () => {
  const finish = hold("oped.list");
  render(<OpedDialog source={A} canPreview={false} {...callbacks} />);
  changed({ oped: ["op-11"] });
  await finish(1, []);
  await finish(0, oped(11));
  expect(screen.queryByTestId("oped-row")).toBeNull();
});

it("音轨列表晚到不能覆盖另一集的用途和默认轨", async () => {
  const finish = hold("assets.tracks");
  const dialog = (row: SourceRow | null) => <TracksDialog source={row} {...callbacks} />;
  const { rerender } = render(dialog(A));
  rerender(dialog(null));
  rerender(dialog(B));
  await finish(1, tracks("B"));
  await finish(0, tracks("A"));
  expect(screen.getByTestId("track-row").textContent).toContain("Track-B");
});

it("先后预览删除两条音轨，只能确认最后点的那条", async () => {
  const list = hold("assets.tracks");
  const finish = hold("assets.deletePreview");
  render(<TracksDialog source={A} {...callbacks} />);
  await list(0, tracks("1", "2"));
  const buttons = screen.getAllByTestId("track-delete");
  fireEvent.click(buttons[0]!);
  fireEvent.click(buttons[1]!);
  const preview = { deletable: true, bytes: 1000, defaults: [], analyses: 0 };
  await finish(1, preview);
  await finish(0, preview);
  expect(screen.getByTestId("track-delete-confirm").textContent).toContain("Track-2");
});

it("批量字幕预览关闭后重开另一组，晚到的旧行不能拿新组的名称渲染", async () => {
  const finish = hold("subtitles.previewMany");
  const dialog = (sources: SourceRow[]) => <SubtitleBatchSheet sources={sources} {...callbacks} />;
  const { rerender } = render(dialog([A]));
  rerender(dialog([]));
  rerender(dialog([B]));
  await finish(1, [{ sourceId: "B", skipped: true }]);
  await finish(0, [{ sourceId: "A", skipped: true }]);
  expect(screen.getByTestId("subtitle-import-batch").textContent).toContain("B.mkv");
});

it("删除字幕的计数和保护选项只属于正在确认的原素材", async () => {
  const finish = hold("subtitles.clearPlan");
  const dialog = (ids: string[] | null) => <SubtitleClearDialog sourceIds={ids} {...callbacks} />;
  const { rerender } = render(dialog(["A"]));
  rerender(dialog(null));
  rerender(dialog(["B"]));
  const plan = { segments: 22, hints: 0, oped: 0, segmentsProtected: 0, hintsProtected: 0, opedProtected: 0, typedKept: 0 };
  await finish(1, plan);
  await finish(0, { ...plan, segments: 11, segmentsProtected: 1 });
  expect(screen.getByTestId("subclear-plan").textContent).toContain("22");
  expect(screen.queryByTestId("subclear-protected")).toBeNull();
});

it("分离人声的默认候选不受上次打开同一组的请求影响", async () => {
  const finish = hold("tracks.separatedVocals");
  const dialog = (ids: string[] | null) => <SeparatedVocalDialog sourceIds={ids} {...callbacks} />;
  const ids = ["A"];
  const { rerender } = render(dialog(ids));
  rerender(dialog(null));
  rerender(dialog(ids));
  await finish(1, [{ model: "New", stem: "vocal", sources: 1 }]);
  await finish(0, [{ model: "Old", stem: "vocal", sources: 1 }]);
  expect(screen.getByTestId("separated-vocal-options").textContent).toContain("New");
});

it("画面绑定切换对象时不显示上一个文件和解绑按钮", async () => {
  const finish = hold("visuals.forSource");
  const dialog = (id: string | null) => <VisualDialog target={id ? { ownerType: "source", id, name: id } : null} {...callbacks} />;
  const { rerender } = render(dialog("A"));
  await finish(0, { origin: "source", mode: "image", state: "ok", path: "A.png" });
  expect(screen.getByTestId("visual-unbind")).toBeTruthy();
  rerender(dialog(null));
  rerender(dialog("B"));
  expect(screen.queryByTestId("visual-unbind")).toBeNull();
  await finish(1, null);
  expect(screen.getByTestId("visual-current").textContent).not.toContain("A.png");
});

it("匹配画面只提交当前选择已预览的画面", async () => {
  const finish = hold("visuals.matchPlan");
  const dialog = (ids: string[] | null) => <MatchPicturesDialog ids={ids} {...callbacks} />;
  const { rerender } = render(dialog(["A"]));
  rerender(dialog(null));
  rerender(dialog(["B"]));
  await finish(1, pictures("B"));
  await finish(0, pictures("A"));
  await act(async () => { fireEvent.click(screen.getByTestId("match-apply")); });
  expect(request).toHaveBeenCalledWith("visuals.matchApply", { items: pictures("B") });
});

it("上次画面匹配提交成功后仍需刷新资料，不能关掉新弹窗", async () => {
  const plan = hold("visuals.matchPlan");
  const finish = hold("visuals.matchApply");
  const dialog = (ids: string[] | null) => <MatchPicturesDialog ids={ids} {...callbacks} />;
  const { rerender } = render(dialog(["A"]));
  await plan(0, pictures("A"));
  fireEvent.click(screen.getByTestId("match-apply"));
  rerender(dialog(null));
  rerender(dialog(["B"]));
  await plan(1, pictures("B"));
  await finish(0, {});
  expect(callbacks.onDone).toHaveBeenCalledOnce();
  expect(callbacks.onClose).not.toHaveBeenCalled();
});

it("识别 OP/ED 晚到时不得把上一集的配对交给当前集确认", async () => {
  const finish = hold("oped.identify");
  const dialog = (row: SourceRow | null) => <OpedDialog source={row} canPreview={false} {...callbacks} />;
  const { rerender } = render(dialog(A));
  fireEvent.click(screen.getByTestId("oped-identify"));
  rerender(dialog(null));
  rerender(dialog(B));
  await finish(0, {
    sourceId: "A", applied: 0, skippedOverlap: 0, errors: [{ code: "duplicate-start", refs: ["1"] }],
    pairs: [{ start: 1, end: 11, suggest: "OP", refs: ["1", "2"] }],
  });
  expect(screen.queryByTestId("oped-pending")).toBeNull();
  expect((screen.getByTestId("oped-identify") as HTMLButtonElement).disabled).toBe(false);
});

it("更改重新定位目录时，应用的是新目录的匹配结果", async () => {
  const finish = hold("sources.relocatePlan");
  const dialog = (folder: string | null) => <RelocateDialog req={folder ? { ids: ["A"], folder } : null} rows={[A]} {...callbacks} />;
  const { rerender } = render(dialog("/old"));
  rerender(dialog(null));
  rerender(dialog("/new"));
  const item = (dir: string) => [{ sourceId: "A", path: dir + "/A.mkv", how: "relative" }];
  await finish(1, item("/new"));
  await finish(0, item("/old"));
  await act(async () => { fireEvent.click(screen.getByTestId("confirm-ok")); });
  expect(request).toHaveBeenCalledWith("sources.relocateMany", { items: item("/new") });
});

it("回导文件更换后不能沿用上一份文件的可保存状态", async () => {
  const finish = hold("reimport.preview");
  const pick = vi.fn().mockResolvedValueOnce(["one.wav"]).mockResolvedValueOnce(["two.wav"]);
  vi.stubGlobal("otto", { ...window.otto, files: { pick } });
  render(<ReimportDialog req={{ assetId: "A", start: 1 }} {...callbacks} />);
  const choose = () => act(async () => { fireEvent.click(screen.getByTestId("reimport-pick")); });
  const disabled = () => (screen.getByTestId("reimport-save") as HTMLButtonElement).disabled;
  await choose();
  const preview = { ok: true, duration: 1, sampleRate: 48000, end: 2, sourceEnd: 2 };
  await finish(0, preview);
  expect(disabled()).toBe(false);
  await choose();
  expect(disabled()).toBe(true);
  await finish(1, { ...preview, ok: false, assetDuration: 1.5 });
  expect(disabled()).toBe(true);
});

const samplePlan = (key: string) => ({
  items: [{ key, name: key, start: 0, end: 1, status: "pending" }], token: "token-" + key,
});

it("整段建采样不会把上一批令牌与这一批原素材拼到一起", async () => {
  const finish = hold("samples.plan");
  const open = (id: string | null) => act(() => useApp.getState().requestNewSamples(id ? { kind: "whole", sourceIds: [id] } : null));
  render(<NewSamplesSheet />);
  open("A");
  open(null);
  open("B");
  await finish(1, samplePlan("B"));
  await finish(0, samplePlan("A"));
  const created = hold("samples.createPlanned");
  fireEvent.click(screen.getByTestId("newsamples-run"));
  expect(request).toHaveBeenCalledWith("samples.createPlanned", {
    from: { kind: "whole", sourceIds: ["B"] }, keys: ["B"], token: "token-B", nature: null,
  });
  await created(0, { ids: [], created: 1 });
});

it("建采样切换到当前音轨时旧计划立即失效", async () => {
  const finish = hold("samples.plan");
  useApp.getState().requestNewSamples({ kind: "segments", sourceId: "A", currentAsset: { id: "cur", label: "CURRENT" } });
  render(<NewSamplesSheet />);
  await finish(0, samplePlan("old"));
  fireEvent.click(screen.getByTestId("table-check-all").querySelector("input")!);
  const disabled = () => (screen.getByTestId("newsamples-run") as HTMLButtonElement).disabled;
  expect(disabled()).toBe(false);
  fireEvent.click(screen.getByTestId("newsamples-track").querySelectorAll("button")[1]!);
  expect(request).toHaveBeenCalledWith("samples.plan", { from: expect.objectContaining({ track: "current" }) });
  expect(disabled()).toBe(true);
  await finish(1, samplePlan("new"));
  expect(screen.getByTestId("newsamples-table").textContent).toContain("new");
  expect(disabled()).toBe(true);
});

it("保存后关窗再打开同一集，旧保存回执不能关闭新草稿", async () => {
  const detail = hold("sources.get");
  const list = hold("assets.tracks");
  const saved = hold("edits.apply");
  const onSaved = vi.fn();
  const dialog = (id: string | null) => <InputSettingsDialog sourceId={id} onClose={callbacks.onClose} onSaved={onSaved} />;
  const open = async (i: number, episode: string) => {
    await list(i, tracks());
    await detail(i, { ...A, episode, work: "Original", source_type: "", version: i, original_bpm: null, streams: [], default_audio_stream: 0 });
  };
  const edit = (episode: string) => fireEvent.change(screen.getByTestId("field-episode"), { target: { value: episode } });
  const { rerender } = render(dialog("A"));
  await open(0, "01");
  edit("02");
  fireEvent.click(screen.getByTestId("confirm-ok"));
  rerender(dialog(null));
  rerender(dialog("A"));
  await open(1, "02");
  edit("draft");
  await saved(0, {});
  expect(onSaved).toHaveBeenCalledOnce();
  expect(callbacks.onClose).not.toHaveBeenCalled();
  expect((screen.getByTestId("field-episode") as HTMLInputElement).value).toBe("draft");
});

it("同一条音轨预览删除失败后，可以原地再试", async () => {
  const list = hold("assets.tracks");
  const finish = hold("assets.deletePreview");
  render(<TracksDialog source={A} {...callbacks} />);
  await list(0, tracks("same"));
  fireEvent.click(screen.getByTestId("track-delete"));
  await finish(0, { code: "asset-not-found", args: {} }, false);
  expect(screen.queryByTestId("track-delete-run")).toBeNull();
  fireEvent.click(screen.getByTestId("track-delete"));
  await finish(1, { deletable: true, bytes: 1000, defaults: [], analyses: 0 });
  expect(screen.getByTestId("track-delete-run")).toBeTruthy();
});

const impact = { mediaState: "available", independentSamples: 0, samples: 2, segments: 0, hints: 0,
  rangeTags: 0, oped: 0, generatedAssets: 0, activeJobs: [] };

it("删除前改选独立化采样，估算只属于最后一次勾选", async () => {
  vi.useFakeTimers();
  const preview = hold("sources.deletePreview");
  const list = hold("samples.list");
  const finish = hold("samples.independPlan");
  render(<DeleteDialog rows={[{ ...A, media_state: "available" }]} ids={["A"]} onDeleted={vi.fn()} {...callbacks} />);
  await preview(0, impact);
  await list(0, { rows: ["one", "two"].map(name => ({ id: name, name, duration: 2 })) });
  fireEvent.click(screen.getByRole("checkbox", { name: "one" }));
  await act(() => vi.advanceTimersByTimeAsync(160));
  fireEvent.click(screen.getByRole("checkbox", { name: "two" }));
  await act(() => vi.advanceTimersByTimeAsync(160));
  await finish(1, [{ bytes: 1048576 }, { bytes: 1048576 }]);
  await finish(0, [{ bytes: 1048576 }]);
  expect(screen.getByTestId("indep-size").textContent).toContain("2.0");
});

it("原素材删除回执不能关闭新开的确认框", async () => {
  const preview = hold("sources.deletePreview");
  const finish = hold("sources.delete");
  const onDeleted = vi.fn();
  const dialog = (ids: string[] | null) => <DeleteDialog ids={ids} rows={[A, B]} onDeleted={onDeleted} {...callbacks} />;
  const { rerender } = render(dialog(["A"]));
  await preview(0, impact);
  fireEvent.click(screen.getByTestId("confirm-ok"));
  rerender(dialog(null));
  rerender(dialog(["B"]));
  await preview(1, impact);
  await finish(0, { released: false });
  expect(onDeleted).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("confirm-ok"));
  await finish(1, { released: false });
  expect(onDeleted).toHaveBeenCalledWith(["B"]);
});
