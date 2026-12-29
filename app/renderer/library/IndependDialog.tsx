// 采样独立化（规格 04 §4.8；UI_PLAN §8「采样右键『独立化…』· 批量」；Q4：声音存 WAV、画面存视频片段）。
// 确认框写明会存什么（切片大小、几个画面片段）与之后的限制（删原片后不能再返回原片看前后文）；在任务里做。
import { showFailure, call } from "../api/core";
import { useDialogRead, useDialogSubmit } from "../api/dialog";
import { ConfirmDialog } from "../components/Overlay";
import { t } from "../i18n";
import { useApp } from "../state/store";
import s from "./Library.module.css";

export function IndependDialog(props: { ids: string[] | null; onClose: () => void }) {
  const toast = useApp((st) => st.toast);
  const ids = props.ids?.length ? props.ids : null;
  const { data: plan } = useDialogRead(ids, ids => call("samples.independPlan", { ids }));
  const { busy, submit } = useDialogSubmit(ids, props.onClose, error => {
    showFailure(error);
    props.onClose();
  });
  const todo = (plan ?? []).filter((x) => !x.independent);
  const mb = todo.reduce((n, x) => n + x.bytes, 0) / 1048576;
  const go = () => submit(async () => {
    await call("samples.independ", { ids: todo.map((x) => x.id) });
    toast({ text: t("indep.queued", { n: todo.length }) });
  });
  return (
    <ConfirmDialog
      isOpen={!!ids}
      busy={busy}
      title={t("indep.title", { n: todo.length })}
      confirmLabel={t("indep.go")}
      confirmDisabled={!todo.length}
      onConfirm={() => void go()}
      onClose={props.onClose}
      testId="independ-dialog"
    >
      <div className={s.hintText}>{t("indep.say")}</div>
      {plan ? <div className={s.mutedText}>{t("indep.size", { n: todo.length, mb: mb.toFixed(1), v: todo.filter((x) => x.picture).length })}</div> : null}
      {plan && plan.length > todo.length ? <div className={s.mutedText}>{t("indep.already", { n: plan.length - todo.length })}</div> : null}
    </ConfirmDialog>
  );
}
