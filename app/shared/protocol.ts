// 渲染进程、preload、主进程共用的类型（与 Core 帧协议对应，见 core/ottosmasher/core/rpc.py）。

export interface CoreErrorWire {
  code: string;
  args: Record<string, unknown>;
}

export type CoreResult<T> = { ok: true; r: T } | { ok: false; e: CoreErrorWire };

export interface CoreEvent {
  e: string;
  d: unknown;
  /** （主进程内部）引起这次资料变化的请求来自哪个窗口 */
  origin?: number;
  /** 资料变化是这个窗口自己的请求引起的（P8：不提示“资料已更新”） */
  own?: boolean;
}

export type CoreState = "starting" | "ready" | "exited" | "fatal";

export interface CoreStatus {
  state: CoreState;
  upgrade?: number;
  error?: CoreErrorWire;
  exitCode?: number | null;
}

export type PlayerName = "source" | "audition";

/** 播放器状态（约每 50 ms 一次）。time：原片播放器为原片秒，试听为区间本地秒；未知为 null。 */
export interface PlayerState {
  player: PlayerName;
  gen: number;
  time: number | null;
  playing: boolean;
  loading: boolean;
  /** 单次范围被引擎截停：每个代次只出现一次 */
  ended: boolean;
  error?: CoreErrorWire;
}

export interface PlayerApi {
  attachVideo(): boolean;
  /** ``assetId`` 给出时按该资产选音源（分离声部用外挂音轨 + 音频延迟）；``coverage`` = 这条音源覆盖的原片秒范围 */
  openSource(sourceId: string, ordinal?: number, assetId?: string): Promise<{ duration: number; hasVideo: boolean; coverage: [number, number] }>;
  play(): void;
  pause(): void;
  /** 返回新代次（之后只认这个代次的状态） */
  seek(t: number): number;
  step(dir: 1 | -1): void;
  /** 原片播放器静音（不影响试听播放器） */
  setMuted(muted: boolean): void;
  playRange(a: number, b: number, loop?: boolean): number;
  /** ``sampleId`` 让舞台画面跟着采样原声走；``onBegin`` 在加载之前通知本次播放代次。 */
  audition(assetId: string, start: number, end: number, loop?: boolean, sampleId?: string, onBegin?: (gen: number) => void): Promise<number>;
  /** 舞台画面换成这个采样的有效画面（null = 没有舞台） */
  showPicture(sampleId: string | null): Promise<void>;
  /** 舞台画面停在资产局部秒 local 那一帧（没在跟着试听时；详情区单击放光标，所有者 2026-10-12） */
  pictureAt(sampleId: string, local: number): void;
  /** 试听渲染结果（Core audio.render 的键）：卡拍、咔哒声；``onBegin`` 同 audition。 */
  auditionRender(key: string, loop?: boolean, onBegin?: (gen: number) => void): Promise<number>;
  stopAudition(): void;
  /** 每帧读引擎当前位置（原片秒 / 试听为区间本地秒）；没有加载时为 null */
  position(player: PlayerName): number | null;
  onState(cb: (s: PlayerState) => void): () => void;
}

/** 命令行 otto：``path`` = 本机可执行的完整路径（发布版的启动器还没做，见 ROADMAP L46，那时为 null）；
 *  ``link`` = 装成命令时的位置；``linked`` = 那里已经是指向 ``path`` 的链接；``conflict`` = 那里有别的普通文件。 */
export interface OttoInfo {
  path: string | null;
  link: string | null;
  linked: boolean;
  conflict: boolean;
}

export type WorkspaceAction = "open" | "new" | "copy" | "recent";

export interface OttoApi {
  workspace: {
    welcomePath: string | null;
    begin(action: "first" | "open", path: string, source?: string): Promise<{ error?: string; sourceError?: string }>;
    list(): Promise<{ current: string; recent: string[] }>;
    switch(action: WorkspaceAction, recent?: string): Promise<void>;
  };
  core: {
    request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<CoreResult<T>>;
    onEvent(cb: (ev: CoreEvent) => void): () => void;
    onStatus(cb: (st: CoreStatus) => void): () => void;
    status(): Promise<CoreStatus>;
    restart(): Promise<void>;
  };
  app: {
    platform: string;
    locale: string;
    /** 界面语言：auto = 跟随系统；变了会重新载入窗口 */
    setLanguage(choice: string): Promise<void>;
    /** 界面渲染出错（全局兜底接住的）：写进工作区的 Data/Logs/desktop-events.log */
    reportRendererError(detail: { message: string; stack: string; componentStack: string }): void;
    /** 重新载入窗口。由主进程做：页面自己的 location.reload() 会被 will-navigate 拦下 */
    reload(): void;
    /** 源码运行（开发版，名叫 OttoSmasher Dev）还是发布版：只用来区分身份，行为一样 */
    build: "source" | "packaged";
  };
  player: PlayerApi;
  files: {
    /** 系统对话框选文件：media 可多选；取消返回空数组 */
    pick(kind: "media" | "media-one" | "subtitle" | "import" | "folder" | "picture" | "reimport" | "lookup" | "models", defaultPath?: string): Promise<string[]>;
    conflict(path: string, batch: boolean): Promise<"skip" | "number" | "replace" | null>;
    /** 在 Finder / 资源管理器中显示（文件不存在时什么也不做） */
    reveal(path: string): Promise<void>;
    /** 拖进窗口的文件的真实路径（只用于“拖文件进原片页”） */
    pathOf(file: File): string;
    /** 拖出：文件已生成且鼠标仍按着时，由主进程启动系统拖拽 */
    startDrag(files: string[], right?: boolean): void;
  };
  links: {
    /** 在系统浏览器里打开一个固定的外部网页（只认主进程里列出的 id，例如 "pymss-studio"） */
    open(id: "pymss-studio"): Promise<void>;
  };
  agent: {
    /** 命令行 otto 在哪、有没有装成命令（设置 › 命令行与 agent） */
    ottoInfo(): Promise<OttoInfo>;
    /** 把 otto 链接到 ~/.local/bin/otto（只在 macOS / Linux；那里已有别的普通文件时不动它） */
    installOtto(): Promise<OttoInfo>;
  };
  reaper: {
    /** 复制 REAPER 交接（规格 12 §12.3）：主进程向 Core 要条目文本（Core 命令 reaper.handoff），写入剪贴板类型 REAPERMedia 并回读校验 */
    copyVoice(params: Record<string, unknown>): Promise<CoreResult<{ files: string[]; manifest: string; count: number }>>;
    copy(params: Record<string, unknown>): Promise<CoreResult<{ files: string[]; manifest: string; count: number }>>;
  };
}

export interface ProbeStats {
  rendered: number;
  renderMsAvg: number;
  renderMsMax: number;
  renderCpuMsAvg: number;
  renderCpuMsMax: number;
  framesShown: number;
  uiMsAvg: number;
  uiMsMax: number;
  hwdec: string | null;
  timePos: number | null;
  paused: boolean;
  frameDrops: number | null;
  decoderDrops: number | null;
  voDelayed: number | null;
  videoFps: number | null;
  estimatedVfFps: number | null;
}

export interface ProbeMetric {
  type: string;
  cpu: number;
  memoryMB: number;
}

/** 阶段 1 的 mpv 渲染桥探针（开发模式）。 */
export interface ProbeApi {
  attach(): boolean;
  open(): Promise<boolean>;
  control(action: "toggle" | "seek" | "seekRel" | "step" | "backStep", value?: number): void;
  stats(): ProbeStats | null;
  metrics(): Promise<ProbeMetric[]>;
  onEvent(cb: (ev: { type: string; name?: string; value?: unknown }) => void): () => void;
}

declare global {
  interface Window {
    otto: OttoApi;
    ottoProbe?: ProbeApi;
  }
}
