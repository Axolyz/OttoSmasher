// Preview only. Playback and selection are separate controls (DECISIONS §13).
import type { ReactNode } from "react";
import s from "./Collection.module.css";

export function Thumb(props: {
  url: string | null;
  size?: "md" | "sm";
  placeholder?: ReactNode;
  testId?: string;
}) {
  return (
    <div className={s.thumb} data-size={props.size ?? "md"} data-has-img={props.url ? "" : undefined} data-testid={props.testId}>
      {props.url ? <img src={props.url} alt="" draggable={false} /> : props.placeholder}
    </div>
  );
}
