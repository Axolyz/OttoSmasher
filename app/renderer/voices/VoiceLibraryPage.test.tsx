import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { Hello } from "../api/types";
import { useApp } from "../state/store";
import { VoiceLibraryPage } from "./VoiceLibraryPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useApp.setState(useApp.getInitialState(), true);
});

it("does not write default preferences when role restoration fails", async () => {
  const request = vi.fn(async (method: string) => {
    if (method === "voiceLibrary.roles") return { ok: true, r: [{ id: "r", name: "test" }] };
    if (method === "ui.get") return { ok: false, e: { code: "core-not-ready", args: {} } };
    return { ok: true, r: null };
  });
  vi.stubGlobal("otto", { core: { request, onEvent: () => () => {} } });
  useApp.setState({ hello: {} as Hello, core: { state: "ready" } });
  render(<VoiceLibraryPage active />);
  await userEvent.click(await screen.findByTestId("voice-library-open"));
  await waitFor(() => expect(useApp.getState().toasts).toHaveLength(1));
  expect(request.mock.calls.filter(([method]) => method === "ui.set")).toEqual([]);
});
