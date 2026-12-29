import { useCallback, useLayoutEffect, useState } from "react";

// 同一对象刷新时保留已展示的内容。切换当次渲染就隐藏，并在提交时丢弃，
// 避免 A → B → A 时重新展示上一次的 A。owner 用稳定的键或打开时保存的对象。
export function useSnapshot<T>(owner: unknown) {
  const [snapshot, setSnapshot] = useState<{ owner: unknown; data: T }>();
  useLayoutEffect(() => {
    setSnapshot(current => current?.owner === owner ? current : undefined);
  }, [owner]);
  const replace = useCallback((data: T | undefined) => {
    setSnapshot(data === undefined ? undefined : { owner, data });
  }, [owner]);
  const update = useCallback((change: (data: T) => T) => {
    setSnapshot(current => {
      if (!current || current.owner !== owner) return current;
      const data = change(current.data);
      return data === current.data ? current : { owner, data };
    });
  }, [owner]);
  return { data: snapshot?.owner === owner ? snapshot?.data : undefined, replace, update };
}
