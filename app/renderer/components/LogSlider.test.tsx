import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LogSlider } from "./LogSlider";

afterEach(cleanup);

it("keeps zero separate from the logarithmic weight steps", () => {
  const change = vi.fn();
  const field = (value: number) => <LogSlider scale="weight" value={value} onChange={change} label="weight" />;
  const { getByRole, rerender } = render(field(1));
  const slider = getByRole("slider") as HTMLInputElement;
  expect(slider.valueAsNumber).toBe(0);
  const step = +slider.max / 2;
  for (const n of [-3, -2.5, -2, -1, 0, 1, 2]) {
    fireEvent.change(slider, { target: { value: n * step } });
    rerender(field(change.mock.lastCall![0]));
    expect(slider.valueAsNumber).toBe(n * step);
  }
  expect(change.mock.calls.flat()).toEqual([0, .125, .25, .5, 1, 2, 4]);
});

it("keeps reciprocal speeds symmetric and leaves hand-entered values untouched", () => {
  const change = vi.fn();
  const field = (value: number) => <LogSlider scale="speed" value={value} onChange={change} label="speed" />;
  const { getByRole, rerender } = render(field(.8));
  const slider = getByRole("slider") as HTMLInputElement;
  const low = slider.valueAsNumber;
  rerender(field(1.25));
  expect(slider.valueAsNumber).toBe(-low);
  rerender(field(3.2));
  expect(slider.getAttribute("aria-valuetext")).toBe("3.2×");
  expect(change).not.toHaveBeenCalled();
  for (const n of [low, 0, -low]) fireEvent.change(slider, { target: { value: n } });
  expect(change.mock.calls.flat()).toEqual([.8, 1, 1.25]);
});
