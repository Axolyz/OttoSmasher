// 按钮：所有页面只用这一个（React Aria 负责按压、键盘、焦点；外观来自设计令牌）。
import { type ReactNode, useCallback, useContext } from "react";
import { Button as RacButton, TooltipTriggerStateContext, type ButtonProps as RacButtonProps } from "react-aria-components";
import s from "./Button.module.css";

export interface ButtonProps extends Omit<RacButtonProps, "className" | "children"> {
  variant?: "primary" | "secondary" | "flat" | "danger";
  size?: "sm" | "md";
  icon?: ReactNode;
  children?: ReactNode;
  title?: string;
}

export function Button({ variant = "secondary", size = "md", icon, children, title, ...rest }: ButtonProps) {
  // React Aria 过滤原生 title。显式 Tip 优先，其余纯图标按钮复用无障碍名称。
  const hasTip = useContext(TooltipTriggerStateContext);
  const hint = hasTip ? undefined : title ?? (icon && !children ? rest["aria-label"] : undefined);
  const setTitle = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    if (hint) node.title = hint;
    else node.removeAttribute("title");
  }, [hint]);
  return (
    <RacButton {...rest} ref={setTitle} aria-label={rest["aria-label"] ?? title} className={`${s.btn} ${s[variant]} ${s[size]}`}>
      {icon ? <span className={s.icon}>{icon}</span> : null}
      {children}
    </RacButton>
  );
}
