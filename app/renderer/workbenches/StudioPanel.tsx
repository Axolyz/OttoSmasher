// PyMSS Studio 状态（设置 → PyMSS Studio；规格 14 §14.6）：找到的安装、版本、活动环境、模型目录、已下载完整的模型（人声 / 三轨标记），
// 可把人声模型设为“默认人声模型”。读取模型列表是一个轻量任务（会起一次 Studio 子进程），完成后自动刷新。
import { useStudioStatus } from "../api/useStudioStatus";
import { Button } from "../components/Button";
import { Callout } from "../components/Controls";
import { errorText, t } from "../i18n";
import s from "./Settings.module.css";

export function StudioPanel(props: { vocalModel: string; onVocalModel: (name: string) => void }) {
  const { status: st, refresh } = useStudioStatus(true);
  if (!st) return null;
  // 没找到 Studio（或没有活动环境）：说明它要另外安装、去哪里下载（所有者 2026-10-10：发布包不带 PyMSS Studio）
  if (!st.ok)
    return (
      <div className={s.itemWide}>
        <Callout tone="bad" testId="studio-status">
          {st.error ? errorText(st.error) : ""}
        </Callout>
        <div className={s.hint}>{t("studio.getSay")}</div>
        <div className={s.btnRow}>
          <Button variant="secondary" onPress={() => void window.otto.links.open("pymss-studio")} data-testid="studio-get">
            {t("studio.getIt")}
          </Button>
          <Button variant="flat" onPress={() => void refresh()} data-testid="studio-refresh">
            {t("studio.refresh")}
          </Button>
        </div>
      </div>
    );
  return (
    <div className={s.itemWide} data-testid="studio-status">
      <div className={s.btnRow}>
        <div className={s.label}>{t("studio.found", { version: st.env?.version ?? t("studio.versionUnknown") })}</div>
        <Button size="sm" variant="flat" isDisabled={!!st.listingJob} onPress={() => void refresh()} data-testid="studio-refresh">
          {t("studio.refresh")}
        </Button>
      </div>
      <div className={`${s.hint} mono`}>{st.env?.app}</div>
      <div className={`${s.hint} mono`}>{t("studio.modelDir", { path: st.env?.model_dir ?? "" })}</div>
      {st.models == null ? (
        <div className={s.hint}>{t("sep.listing")}</div>
      ) : (
        <ul className={s.modelList}>
          {st.models.map((m) => (
            <li key={m.name}>
              <span className="mono">{m.name}</span>
              <span className={s.hint}>{m.stems.join(" | ")}</span>
              {m.vocal ? <span className={s.tag}>{t("studio.vocal")}</span> : null}
              {m.threeTrack ? <span className={s.tag}>{t("sep.threeTrack")}</span> : null}
              <span className={s.grow} />
              {m.vocal ? (
                m.name === props.vocalModel ? (
                  <span className={s.hint}>{t("sep.preferred")}</span>
                ) : (
                  <Button size="sm" variant="flat" onPress={() => props.onVocalModel(m.name)}>
                    {t("studio.setDefault")}
                  </Button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
