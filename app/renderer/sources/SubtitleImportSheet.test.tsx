import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { setupCoreTests } from "../api/coreTest";
import type { SourceRow } from "../api/types";
import { SubtitleImportSheet } from "./SubtitleImportSheet";

const { hold, request } = setupCoreTests();
const source = { id: "s", path: "s.mkv", subtitle_path: "a.srt" } as SourceRow;
const counts = { new: 0, replace: 0, update: 0, skip: 0, removed: 0, removedProtected: 0, invalid: 0, excluded: 0, unchanged: 0 };
const file = (name: string, exclude: number[] = []) => ({
  fileName: name, path: name, token: name + exclude.join(","), problems: [], speakers: [], hints: [],
  oped: { pairs: [], errors: [] },
  counts: { hints: counts, oped: counts, segments: { ...counts, new: 3 - exclude.length, excluded: exclude.length } },
  segments: [1, 2, 3].map(no => ({
    no, ref: String(no), start: no, end: no + 0.5, text: name + "-" + no, raw: "", speakers: [], conflicts: [],
    status: exclude.includes(no) ? "excluded" : "new", reason: exclude.includes(no) ? "unchecked" : null,
  })),
});
const sheet = () => render(<SubtitleImportSheet source={source} onDone={vi.fn()} onClose={vi.fn()} />);

it("换字幕文件时不能在新文件预览返回前操作旧文件行号", async () => {
  vi.stubGlobal("otto", { ...window.otto, files: { pick: async () => ["b.srt"] } });
  const finish = hold("subtitles.preview");
  sheet();
  await finish(0, file("a.srt"));
  expect(screen.getByText("a.srt-1")).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByTestId("subimport-pick")); });
  expect(screen.queryByText("a.srt-1")).toBeNull();
  expect((screen.getByTestId("subimport-run") as HTMLButtonElement).disabled).toBe(true);
  await finish(1, file("b.srt"));
  expect(screen.getByText("b.srt-1")).toBeTruthy();
});

it("预览未返回时连续取消两行，整批导入保留两次取消", async () => {
  const finish = hold("subtitles.preview");
  hold("subtitles.import");
  sheet();
  await finish(0, file("a.srt"));
  fireEvent.click(screen.getByRole("checkbox", { name: "导入第 1 行" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "导入第 2 行" }));
  expect(request).toHaveBeenLastCalledWith("subtitles.preview", expect.objectContaining({
    options: expect.objectContaining({ exclude: [1, 2] }),
  }));
  await finish(2, file("a.srt", [1, 2]));
  await finish(1, file("a.srt", [1]));
  fireEvent.click(screen.getByTestId("subimport-run"));
  expect(request).toHaveBeenCalledWith("subtitles.import", expect.objectContaining({
    token: "a.srt1,2", options: expect.objectContaining({ exclude: [1, 2] }),
  }));
});
