import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionList } from "./ActionList";

afterEach(cleanup);

it("播放跟随和选区只更新行标记，搜索变化仍刷新内容", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const paint = vi.fn((id: string) => id);
  const list = (current: string | null, selected: string[], prefix = "") => (
    <ActionList label="Lines" items={items} current={current} selected={new Set(selected)} pauseFollowMs={0}
      onPress={() => {}} textValue={r => r.id} renderDeps={[prefix]}
      render={r => paint(prefix + r.id)} rowTestId="line" />
  );
  const { rerender } = render(list(null, ["a"]));
  const [a, b, c] = screen.getAllByTestId("line");
  // jsdom 没有布局与滚动。主动走播放跟随分支，避免结果取决于进程启动了多久。
  b!.scrollIntoView = vi.fn();
  c!.scrollIntoView = vi.fn();
  expect(a!.dataset.selectedRow).toBe("true");
  paint.mockClear();
  rerender(list("b", ["b", "c"]));
  expect(a!.dataset.selectedRow).toBeUndefined();
  expect(b!.dataset.current).toBe("true");
  expect(b!.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  expect(b!.dataset.selectedRow).toBe("true");
  expect(c!.dataset.selectedRow).toBe("true");
  rerender(list("c", []));
  expect(b!.dataset.current).toBeUndefined();
  expect(c!.dataset.selectedRow).toBeUndefined();
  expect(c!.dataset.current).toBe("true");
  expect(c!.scrollIntoView).toHaveBeenCalledOnce();
  expect(paint).not.toHaveBeenCalled();
  rerender(list("c", [], "*"));
  expect(screen.getByText("*c").closest("[data-testid=line]")?.getAttribute("data-current")).toBe("true");
});
