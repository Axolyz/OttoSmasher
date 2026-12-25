import { describe, expect, it } from "vitest";
import type { SourceRow } from "../api/types";
import { displayName, displayTitle, durationText, noSubtitles, relDir } from "./rowInfo";

const row = (o: Partial<SourceRow>): SourceRow =>
  ({ path: "/g/se/battle/hit.ogg", import_root: "/g", has_video: false, subtitle_path: null, duration: 0.17, ...o }) as SourceRow;

describe("source row info", () => {
  it("keeps export names and viewer titles distinct", () => {
    const source = row({ work: "Work", episode: "01" });
    expect(displayName(source)).toBe("Work 01");
    expect(displayTitle(source)).toBe("Work · 01");
    expect(displayName(row({}))).toBe("hit");
    expect(displayTitle(row({}))).toBe("hit.ogg");
  });
  it("relative folder under the import root", () => {
    expect(relDir(row({}))).toBe("se/battle");
    expect(relDir(row({ path: "/g/hit.ogg" }))).toBe("");
    expect(relDir(row({ path: "/gx/hit.ogg" }))).toBe("");
    expect(relDir(row({ import_root: null }))).toBe("");
    expect(relDir(row({ path: "C:\\g\\se\\hit.ogg", import_root: "C:\\g" }))).toBe("se");
    // 原片文件夹：作品文件夹下面的子目录
    expect(relDir(row({ root_id: "r", rel_path: "Game/se/ui/hit.ogg" }))).toBe("se/ui");
    expect(relDir(row({ root_id: "r", rel_path: "Game/hit.ogg" }))).toBe("");
  });
  it("duration: seconds under a minute, clock above", () => {
    expect(durationText(0.17)).toContain("0.17");
    expect(durationText(1436)).toBe("23:56");
  });
  it("no subtitles = no file and no markers", () => {
    expect(noSubtitles(row({}))).toBe(true);
    expect(noSubtitles(row({ subtitle_path: "/a.srt" }))).toBe(false);
    expect(noSubtitles(row({ counts: { lines: 0, hasMarkers: true, oped: 0, samples: 0, speech: 0, analyzed: 0 } }))).toBe(false);
  });
  it("source-folder rows show the subfolder inside the work folder", () => {
    expect(relDir(row({ root_id: "r", rel_path: "Game/se/ui/hit.ogg" }))).toBe("se/ui");
    expect(relDir(row({ root_id: "r", rel_path: "Game/hit.ogg" }))).toBe("");
  });
});
