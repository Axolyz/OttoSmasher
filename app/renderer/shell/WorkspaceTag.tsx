import { ChevronDown, Copy, Folder, FolderOpen, FolderPlus, FolderSearch } from "lucide-react";
import { useEffect, useState } from "react";
import type { WorkspaceAction } from "../../shared/protocol";
import { Button } from "../components/Button";
import { ProgressBar } from "../components/Controls";
import { DialogBox } from "../components/Overlay";
import { AnchoredPanel } from "../components/Panel";
import { t } from "../i18n";
import { useApp } from "../state/store";
import s from "./Shell.module.css";

const name = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function WorkspaceTransition({ copying }: { copying: boolean }) {
  const waiting = t(copying ? "workspace.copying" : "workspace.switching");
  return (
    <DialogBox isOpen title={waiting} onClose={() => {}} footer={false} width={360}>
      <ProgressBar value={null} label={waiting} />
    </DialogBox>
  );
}

export function WorkspaceTag() {
  const hello = useApp((st) => st.hello);
  const state = useApp((st) => st.core.state);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<WorkspaceAction | null>(null);
  const [items, setItems] = useState<{ current: string; recent: string[] }>();
  const dev = window.otto.app.build === "source";
  useEffect(() => {
    if (open || !hello) void window.otto.workspace.list().then(setItems);
  }, [open, hello]);
  const current = hello?.workspace ?? items?.current;
  if (!current) return null;
  const change = async (action: WorkspaceAction, path?: string) => {
    setOpen(false);
    setBusy(action);
    try {
      await window.otto.workspace.switch(action, path);
    } finally {
      setBusy(null);
    }
  };
  const tip = hello ? t("top.workspace.tip", { path: current, version: hello.version, build: t(dev ? "top.build.source" : "top.build.packaged") }) : current;
  return (
    <AnchoredPanel title={t("workspace.current")} isOpen={open} onOpenChange={setOpen} width={360} testId="workspace-panel"
      trigger={
        <Button variant="flat" size="sm" isDisabled={state === "starting" || !!busy}
          aria-label={t("workspace.choose", { name: name(current) })}>
          <span className={s.wsTag} data-testid="workspace-tag" title={tip}>
            {dev ? <span className={s.devMark}>{t("top.build.devMark")}</span> : null}
            <span data-user-data="">{name(current)}</span>
          </span>
          <ChevronDown size={13} />
        </Button>
      }>
      <div className={s.wsCurrent} data-user-data="">{current}</div>
      <div className={s.wsActions}>
        <Button variant="flat" icon={<FolderPlus />} data-testid="workspace-new" onPress={() => void change("new")}>{t("workspace.new")}</Button>
        <Button variant="flat" icon={<FolderOpen />} data-testid="workspace-open" onPress={() => void change("open")}>{t("workspace.open")}</Button>
        <Button variant="flat" icon={<FolderSearch />} data-testid="workspace-reveal" onPress={() => {
          setOpen(false);
          void window.otto.files.reveal(current);
        }}>{t("workspace.reveal")}</Button>
        <Button variant="flat" icon={<Copy />} data-testid="workspace-copy" isDisabled={state !== "ready"} onPress={() => void change("copy")}>{t("workspace.copy")}</Button>
      </div>
      {!!items?.recent.length && (
        <>
          <div className={s.wsHeading}>{t("workspace.recent")}</div>
          <div className={s.wsActions}>
            {items.recent.map((path) => (
              <Button key={path} variant="flat" icon={<Folder />} title={path} data-testid="workspace-recent" onPress={() => void change("recent", path)}>
                <span className={s.wsPath} title={path} data-user-data="">{name(path)}<small>{path}</small></span>
              </Button>
            ))}
          </div>
        </>
      )}
    </AnchoredPanel>
  );
}
