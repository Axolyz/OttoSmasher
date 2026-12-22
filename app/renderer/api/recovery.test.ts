import { afterEach, expect, it, vi } from "vitest";
import { recoveryAction } from "./core";
import { useApp } from "../state/store";

afterEach(() => {
  vi.unstubAllGlobals();
  useApp.setState(useApp.getInitialState(), true);
});

it("reveals the existing conflict, not the missing destination", () => {
  const reveal = vi.fn();
  vi.stubGlobal("otto", { files: { reveal } });
  recoveryAction({ code: "output-directory", args: { path: "/output/date", reveal: "/output" } })?.run();
  expect(reveal).toHaveBeenCalledWith("/output");
});

it("routes a model failure and a known sample without guessing at unknown targets", () => {
  recoveryAction({ code: "model-file-missing", args: {} })?.run();
  expect(useApp.getState().settingsGroup).toBe("models");
  recoveryAction({ code: "rhythm-no-analysis", args: { id: "sample-a" } })?.run();
  expect(useApp.getState().speechRequest).toEqual({ entry: "samples", ids: ["sample-a"] });
  expect(recoveryAction({ code: "rhythm-no-analysis", args: {} })).toBeUndefined();
  expect(recoveryAction({ code: "unknown", args: { path: "foo" } })).toBeUndefined();
});
