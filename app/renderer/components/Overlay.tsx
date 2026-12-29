// 弹出物：提示、全屏工作台、确认框、右侧抽屉（UI_PLAN §5）。菜单在 Menu.tsx，锚定小面板在 Panel.tsx。
import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type PointerEvent, type FocusEvent } from "react";
import {
  Dialog,
  Modal,
  ModalOverlay,
  Tooltip,
  TooltipTrigger,
} from "react-aria-components";
import { t } from "../i18n";
import { Button } from "./Button";
import s from "./Overlay.module.css";

export function Tip(props: { content: ReactNode; children: ReactNode; placement?: "top" | "bottom" | "start" | "end" }) {
  return (
    <TooltipTrigger delay={500} closeDelay={80}>
      {props.children}
      <Tooltip className={s.tooltip} placement={props.placement ?? "bottom"} offset={6}>
        {props.content}
      </Tooltip>
    </TooltipTrigger>
  );
}

/** 密集列表共用一个提示。只在悬停或键盘聚焦后构造内容，不给每个可拖动的标记挂一套浮层。 */
export function useItemTip<T>(items: readonly T[], render: (item: T) => ReactNode) {
  const id = useId();
  const anchor = useRef<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  // 同一行在分页刷新时可能换成新的对象。按触发点的位置读取当前项。
  const [active, setActive] = useState<number | null>(null);
  const hide = () => {
    window.clearTimeout(timer.current);
    setActive(null);
  };
  useEffect(() => {
    if (active == null) return;
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    const scroll = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(anchor.current)) hide();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [active]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const bind = (index: number) => ({
    "aria-describedby": index === active ? id : undefined,
    onPointerEnter(e: PointerEvent<HTMLElement>) {
      if (e.buttons || e.pointerType === "touch") return;
      hide();
      anchor.current = e.currentTarget;
      timer.current = window.setTimeout(() => setActive(index), 400);
    },
    onFocus(e: FocusEvent<HTMLElement>) {
      if (e.currentTarget !== e.target || !e.currentTarget.matches(":focus-visible")) return;
      hide();
      anchor.current = e.currentTarget;
      setActive(index);
    },
    onPointerDown: hide, onPointerLeave: hide, onBlur: hide,
  });
  const item = active == null ? null : items[active];
  const tip = item != null && anchor.current?.isConnected
    ? <TooltipTrigger isOpen onOpenChange={open => { if (!open) hide(); }}>
        <Tooltip triggerRef={anchor} placement="bottom" offset={7} className={`${s.tooltip} ${s.detailTip}`}>
          <div id={id}>{render(item)}</div>
        </Tooltip>
      </TooltipTrigger> : null;
  return { bind, tip };
}

/** 全屏工作台：从底部升起，覆盖页面（保留左侧导航）；Esc 或“关闭”落下；同一时刻只有一个。 */
export function Sheet(props: {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** 标题旁的说明（对象、文件名） */
  sub?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  /** 底栏：左侧说明 + 右侧按钮（取消 / 主动作） */
  footer?: ReactNode;
  testId?: string;
}) {
  return (
    <ModalOverlay isOpen={props.isOpen} onOpenChange={(o) => !o && props.onClose()} isDismissable className={s.sheetOverlay}>
      <Modal className={s.sheet}>
        <Dialog className={s.sheetDialog} aria-label={props.title} data-testid={props.testId}>
          <div className={s.sheetHead}>
            <h2 className={s.sheetTitle}>{props.title}</h2>
            {props.sub ? <span className={s.sheetSub}>{props.sub}</span> : null}
            <div className={s.grow} />
            {props.actions}
            <Button variant="flat" onPress={props.onClose} icon={<X />}>
              {t("common.close")}
              <kbd className={s.kbd}>Esc</kbd>
            </Button>
          </div>
          <div className={s.sheetBody}>{props.children}</div>
          {props.footer ? <div className={s.sheetFoot}>{props.footer}</div> : null}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** 确认框（UI_PLAN §5）：居中、小；写清做什么、不做什么。Esc / 取消关闭。 */
export function ConfirmDialog(props: {
  isOpen: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  testId?: string;
}) {
  return (
    <ModalOverlay isOpen={props.isOpen} onOpenChange={(o) => !o && props.onClose()} isDismissable className={s.dialogOverlay}>
      <Modal className={s.dialog}>
        <Dialog className={s.dialogInner} aria-label={props.title} data-testid={props.testId}>
          <h2 className={s.dialogTitle}>{props.title}</h2>
          <div className={s.dialogBody}>{props.children}</div>
          <div className={s.dialogActions}>
            <Button variant="flat" onPress={props.onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              variant={props.danger ? "danger" : "primary"}
              onPress={props.onConfirm}
              isPending={props.busy}
              isDisabled={props.confirmDisabled}
              data-testid="confirm-ok"
            >
              {props.confirmLabel}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** 居中对话框（UI_PLAN §5“确认框”一类，但没有单一的确认动作）：OP/ED、人声/音效与默认轨这类就地管理的小表。底栏默认只有“关闭”。 */
export function DialogBox(props: { isOpen: boolean; onClose: () => void; title: string; mark?: ReactNode; sub?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number; testId?: string }) {
  return (
    <ModalOverlay isOpen={props.isOpen} onOpenChange={(o) => !o && props.onClose()} isDismissable className={s.dialogOverlay}>
      <Modal className={s.dialog} style={props.width ? { width: `min(${props.width}px, calc(100vw - 48px))` } : undefined}>
        <Dialog className={s.dialogInner} aria-label={props.title} data-testid={props.testId}>
          <div>
            <h2 className={s.dialogTitle}>{props.title}{props.mark}</h2>
            {props.sub ? <div className={s.dialogSub}>{props.sub}</div> : null}
          </div>
          <div className={s.dialogBody}>{props.children}</div>
          <div className={s.dialogActions}>
            {props.footer ?? (
              <Button variant="secondary" onPress={props.onClose}>
                {t("common.close")}
              </Button>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** 右侧抽屉（任务与日志）。 */
export function Drawer(props: { isOpen: boolean; onClose: () => void; title: string; children: ReactNode }) {
  return (
    <ModalOverlay isOpen={props.isOpen} onOpenChange={(o) => !o && props.onClose()} isDismissable className={s.drawerOverlay}>
      <Modal className={s.drawer}>
        <Dialog className={s.drawerDialog} aria-label={props.title}>
          <div className={s.sheetHead}>
            <h2 className={s.drawerTitle}>{props.title}</h2>
            <div className={s.grow} />
            <Button variant="flat" size="sm" onPress={props.onClose} icon={<X />} aria-label={t("common.close")} />
          </div>
          <div className={s.drawerBody}>{props.children}</div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
