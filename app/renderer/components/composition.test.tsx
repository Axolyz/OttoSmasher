import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TextArea, TextField } from "./Fields";
import { installCompositionGuard } from "./composition";

installCompositionGuard();
afterEach(cleanup);

it.each(["input", "textarea"])("commits only finalized IME text in %s", field => {
  const save = vi.fn(), submit = vi.fn();
  function Editor() {
    const [value, set] = useState("");
    const props = { value, label: "Text", onChange(next: string) { set(next); save(next); } };
    return field === "input" ? <TextField {...props} onSubmit={submit} /> : <TextArea {...props} />;
  }
  const el = render(<Editor />).getByRole("textbox");
  fireEvent.compositionStart(el);
  fireEvent.change(el, { target: { value: "ni'hao" } });
  fireEvent.keyDown(el, { key: "Enter", isComposing: true });
  expect(save).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.change(el, { target: { value: "你好" } });
  fireEvent.compositionEnd(el, { data: "你好" });
  expect(save.mock.calls).toEqual([["你好"]]);
  fireEvent.keyDown(el, { key: "Enter", keyCode: 229 });
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(el, { key: "Enter" });
  expect(submit).toHaveBeenCalledTimes(field === "input" ? 1 : 0);
});
