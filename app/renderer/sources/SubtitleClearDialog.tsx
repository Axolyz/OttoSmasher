// 删除导入的字幕标记（所有者 2026-10-31）：原素材上从字幕来的段、音效提示、字幕规则标的 OP/ED 一次删掉（一个编辑批次，能撤销），
// 之后可以从头重新导入。手输的段不删；改过的 / 有人工音素的默认留下（勾选才删）。采样不删，只是不再读到这些段。
import { useEffect, useState } from "react";
import { call } from "../api/core";
import { useDialogRead, useDialogSubmit } from "../api/dialog";
import { Checkbox } from "../components/Controls";
import { ConfirmDialog } from "../components/Overlay";
import { t } from "../i18n";
import { useApp } from "../state/store";
import s from "./Sources.module.css";

export function SubtitleClearDialog(props: { sourceIds: string[] | null; onClose: () => void }) {
  const ids = props.sourceIds;
  const { data: plan } = useDialogRead(ids, sourceIds => call("subtitles.clearPlan", { sourceIds }));
  const { busy, submit } = useDialogSubmit(ids, props.onClose);
  const [withProtected, setWithProtected] = useState(false);
  const toast = useApp((st) => st.toast);
  useEffect(() => { setWithProtected(false); }, [ids]);
  const protectedN = plan ? plan.segmentsProtected + plan.hintsProtected + plan.opedProtected : 0;
  const total = plan ? plan.segments + plan.hints + plan.oped - (withProtected ? 0 : protectedN) : 0;
  const run = () => {
    if (!ids || !plan || !total) return;
    return submit(async () => {
      const r = await call("subtitles.clear", { sourceIds: ids, protected: withProtected });
      toast({ text: t("subclear.done", { segments: r.segments, hints: r.hints, oped: r.oped }) });
    });
  };
  return (
    <ConfirmDialog
      isOpen={!!props.sourceIds}
      title={t("subclear.title", { n: props.sourceIds?.length ?? 0 })}
      confirmLabel={t("subclear.confirm", { n: total })}
      danger
      busy={busy}
      confirmDisabled={!total}
      onConfirm={() => void run()}
      onClose={props.onClose}
      testId="subtitle-clear"
    >
      {plan ? (
        <div className={s.clearBody}>
          <p data-testid="subclear-plan">
            {t("subclear.plan", { segments: plan.segments, hints: plan.hints, oped: plan.oped })}
            {plan.segmentsAnalyzed ? ` ${t("subclear.analyzed", { n: plan.segmentsAnalyzed })}` : ""}
            {plan.usedBy ? ` ${t("subclear.usedBy", { n: plan.usedBy })}` : ""}
          </p>
          {protectedN ? (
            <Checkbox isSelected={withProtected} onChange={setWithProtected} label={t("subclear.protected", { n: protectedN })} testId="subclear-protected">
              {t("subclear.protected", { n: protectedN })}
            </Checkbox>
          ) : null}
          <p className={s.hint}>{t("subclear.note", { typed: plan.typedKept })}</p>
        </div>
      ) : null}
    </ConfirmDialog>
  );
}
