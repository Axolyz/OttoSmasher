// 全局外壳（UI_PLAN §1）：三页常驻（切页只隐藏不卸载）、左侧导航、顶栏、全局播放条、任务抽屉、设置工作台。
import { useEffect, useRef } from "react";
import { call } from "../api/core";
import type { Hello } from "../api/types";
import { Sheet } from "../components/Overlay";
import { Toasts } from "../components/Toasts";
import { LibraryPage } from "../library/LibraryPage";
import { keys, t } from "../i18n";
import { SourcesPage } from "../sources/SourcesPage";
import { fileSize } from "../format";
import { onAuditionState } from "../state/audition";
import { type Page, useApp, visiblePages } from "../state/store";
import { VoiceLibraryPage } from "../voices/VoiceLibraryPage";
import { ToolsPage } from "../tools/ToolsPage";
import { SpeechDialog } from "./SpeechDialog";
import { FlattenSheet } from "./FlattenSheet";
import { useFlattenDoneToast } from "./FlattenResults";
import { SeparationDialog } from "../sources/SeparationDialog";
import { NewSamplesSheet } from "../sources/NewSamplesSheet";
import { SettingsSheet } from "../workbenches/SettingsSheet";
import { AgentConfirmHost } from "./AgentLink";
import { CoreBanner } from "./CoreBanner";
import { Dock } from "./Dock";
import { ManageTags } from "./ManageTags";
import { Palette } from "./Palette";
import { Rail } from "./Rail";
import s from "./Shell.module.css";
import { TaskDrawer, useJobs } from "./TaskDrawer";
import { navigate } from "../state/navigation";
import { TopBar } from "./TopBar";
import { useUndo } from "./useUndo";


function isTyping(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || (el as HTMLElement).isContentEditable;
}

/** 工作区的界面语言设置（general.ui_language）交给主进程：变了会重新载入窗口 */
async function applyLanguage(): Promise<void> {
  const list = await call("settings.list");
  await window.otto.app.setLanguage(String(list["general.ui_language"]?.value ?? "auto"));
}

export function App() {
  const st = useApp();
  const jobs = useJobs();
  const undo = useUndo();
  useFlattenDoneToast();
  const restored = useRef(false);
  const active = jobs.filter((j) => j.status === "queued" || j.status === "running").length;

  useEffect(() => window.otto.player.onState(onAuditionState), []);

  // Core 状态
  useEffect(() => {
    void window.otto.core.status().then(st.setCore);
    return window.otto.core.onStatus(st.setCore);
  }, [st.setCore]);

  // Core 就绪：握手、恢复界面状态（规格 03 §3.1：重启恢复各页条件与当前对象）
  useEffect(() => {
    if (st.core.state !== "ready") return;
    void applyLanguage();
    const hello = call("core.hello").then((h) => {
      st.setHello(h);
      if (h.interrupted_on_start > 0) st.toast({ text: t("tasks.interruptedOnStart", { n: h.interrupted_on_start }) });
    });
    void Promise.all([call("ui.get", { page: "shell" }), hello]).then(([v]) => {
      if (typeof v.page === "string" && visiblePages().includes(v.page as Page)) st.setPage(v.page as Page);
      if (v.theme === "light" || v.theme === "dark") st.setTheme(v.theme);
      st.setProjectAutoJoin(v.projectAutoJoin !== false);
      st.setCurrentProject(typeof v.currentProject === "string" ? v.currentProject : null);
      restored.current = true;
      // 新工作区第一次打开、缺模型权重：提醒一次去哪里下载（所有者 2026-10-10：发布包不带模型；只提醒，不自动下载）
      if (!v.modelsReminded) {
        void call("models.downloadPlan", {}).then((items) => {
          if (!items.length) return;
          void call("ui.set", { page: "shell", key: "modelsReminded", value: true });
          st.toast({
            text: t("models.startupMissing", { n: items.length, size: fileSize(items.reduce((a, x) => a + (x.size ?? 0), 0)) }),
            action: { label: t("models.goDownload"), run: () => st.openSettings("models") },
          });
        }, () => {});
      }
    }, () => st.setCurrentProject(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.core.state]);

  useEffect(() => {
    if (restored.current) void call("ui.set", { page: "shell", key: "page", value: st.page });
  }, [st.page]);
  useEffect(() => {
    document.documentElement.dataset.theme = st.theme;
    if (restored.current) void call("ui.set", { page: "shell", key: "theme", value: st.theme });
  }, [st.theme]);

  // 「刷新浏览列表」的程序入口（自动化测试用：自己窗口的请求引起的变化不提示“资料已更新”）
  useEffect(() => {
    const on = () => st.refreshLists();
    window.addEventListener("otto:refresh-lists", on);
    return () => window.removeEventListener("otto:refresh-lists", on);
  }, [st]);

  // 真实用户输入（键盘、指针、滚轮）报给 Core，作空闲自动整理的计时（13 §13.3.3：界面轮询不算）；最多 15 秒一次
  useEffect(() => {
    let last = 0;
    const on = () => {
      const now = Date.now();
      if (now - last < 15000) return;
      last = now;
      void call("app.userInput", {}).catch(() => {});
    };
    for (const ev of ["keydown", "pointerdown", "wheel"]) window.addEventListener(ev, on, { passive: true, capture: true });
    return () => {
      for (const ev of ["keydown", "pointerdown", "wheel"]) window.removeEventListener(ev, on, { capture: true });
    };
  }, []);

  // 视频片段导出完成（任务）：播放条显示文件，提示里写补了几帧黑帧（规格 12 §12.5）
  useEffect(
    () =>
      window.otto.core.onEvent((ev) => {
        if (ev.e !== "exports.videoDone") return;
        const d = ev.d as { path: string; black: number };
        const name = d.path.split(/[\\/]/).pop() ?? d.path;
        st.setLastExport([d.path]);
        st.toast({
          text: d.black ? t("video.doneBlack", { name, n: d.black }) : t("video.done", { name }),
          action: { label: t("sources.reveal"), run: () => void window.otto.files.reveal(d.path) },
        });
      }),
    [st],
  );

  // 资料变化只提示，不自动刷新（P8）
  useEffect(
    () =>
      window.otto.core.onEvent((ev) => {
        if (ev.e === "data.changed") {
          const d = ev.d as Record<string, string[]>;
          if (d.setting?.includes("general.ui_language")) void applyLanguage();
          // 自己的操作（本窗口的请求引起的）不提示；任务、后台、别的窗口改的才提示（L13）
          if (!ev.own && Object.keys(d).some((k) => k !== "setting")) st.setStale(true);
        }
      }),
    [st.setStale],
  );

  // 全局快捷键（UI_PLAN §7）
  useEffect(() => {
    const move = (e: Event, direction: "back" | "forward") => {
      const { page } = useApp.getState();
      if (e.defaultPrevented || (page !== "library" && page !== "sources") ||
          document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      e.preventDefault();
      void navigate(direction);
    };
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) move(e, e.button === 3 ? "back" : "forward");
    };
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey && (e.key === "[" || e.key === "]") && !isTyping(document.activeElement)) {
        return move(e, e.key === "[" ? "back" : "forward");
      }
      // ⌘K 命令面板：输入框里也生效（03 §3 快捷键表）
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        st.setPaletteOpen(!useApp.getState().paletteOpen);
      } else if (mod && ["1", "2", "3", "4"].includes(e.key)) {
        e.preventDefault();
        const target = visiblePages()[Number(e.key) - 1];
        if (target) {
          st.setSettingsOpen(false);
          st.setPage(target);
        }
      } else if (mod && e.key === ",") {
        e.preventDefault();
        st.setSettingsOpen(true);
      } else if (mod && e.key.toLowerCase() === "j") {
        e.preventDefault();
        st.setTasksOpen(!useApp.getState().tasksOpen);
      } else if (mod && e.key.toLowerCase() === "z" && !e.shiftKey && !isTyping(document.activeElement)) {
        e.preventDefault();
        void undo();
      } else if (e.key === "?" && !isTyping(document.activeElement)) {
        st.setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, [st, undo]);

  return (
    <div className={s.app}>
      <Rail activeJobs={active} />
      <div className={s.main}>
        <div>
          <CoreBanner />
        </div>
        <TopBar />
        <div className={s.pages}>
          <div className={`${s.page} ${st.page === "library" ? "" : s.hidden}`}>
            <LibraryPage />
          </div>
          <div className={`${s.page} ${st.page === "sources" ? "" : s.hidden}`}>
            <SourcesPage />
          </div>
          <div className={`${s.page} ${st.page === "tools" ? "" : s.hidden}`}>
            <ToolsPage active={st.page === "tools"} />
          </div>
          <div className={`${s.page} ${st.page === "voices" ? "" : s.hidden}`}>
            <VoiceLibraryPage active={st.page === "voices"} />
          </div>
        </div>
        <Dock />
      </div>
      <TaskDrawer jobs={jobs} />
      <SettingsSheet />
      <SpeechDialog />
      <SeparationDialog />
      <FlattenSheet />
      <NewSamplesSheet />
      <ManageTags />
      <AgentConfirmHost />
      <Palette />
      <Sheet isOpen={st.shortcutsOpen} onClose={() => st.setShortcutsOpen(false)} title={t("shortcuts.title")}>
        <table className={s.keys}>
          <tbody>
            {[
              ["⌘K", t("top.command")],
              ["⌘1 / ⌘2 / ⌘3 / ⌘4", t("shortcuts.pages")],
              ["⌘[ / ⌘]", t("nav.back") + " / " + t("nav.forward")],
              ["⌘,", t("shortcuts.settings")],
              ["⌘J", t("shortcuts.tasks")],
              ["⌘Z", t("shortcuts.undo")],
              ["⌘F · ⌘⇧F", t("shortcuts.find")],
              ["?", t("shortcuts.help")],
              ["Esc", t("shortcuts.esc")],
              ["Space / B", t("shortcuts.audition")],
              [t("shortcuts.dragButtons"), t("shortcuts.dragOut")],
              ["⌘C", t("shortcuts.reaper")],
              ["Space · ⇧Space · L", t("shortcuts.wavePlay")],
              ["I / O", t("shortcuts.waveMark")],
              ["F · Z", t("shortcuts.waveZoom")],
              ["← → · ⇧ · ⌥", t("shortcuts.waveStep")],
            ].map(([k, v]) => (
              <tr key={k}>
                <td className="mono">{keys(k!)}</td>
                <td>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Sheet>
      <Toasts />
    </div>
  );
}
