// 本地标签提升为区段标签（规格 07 §7.4、04 §4.3、16 R5.6）：显式操作，预览后应用，可撤销。
// 作用域默认取资产的角色（两个角色时让用户选；没有角色 → 只作用于这个资产，时间用资产局部秒）；时间默认 = 采样选区换算到对应坐标，可改。
// 应用后：本地标签消失，有效标签仍在（改为来自区段）。
import { useMemo, useState } from "react";
import { messageOf, CoreFailure, call } from "../api/core";
import { useDialogRead, useDialogSubmit } from "../api/dialog";
import type { SampleRow } from "../api/types";
import { Button } from "../components/Button";
import { Callout, Checkbox, Segmented } from "../components/Controls";
import { TimeField } from "../components/Fields";
import { DialogBox } from "../components/Overlay";
import { clock } from "../format";
import { t } from "../i18n";
import { useUndo } from "../shell/useUndo";
import { useApp } from "../state/store";
import s from "./Library.module.css";

type Actions = { onClose: () => void; onDone: () => void };

export function PromoteDialog({ sample, ...actions }: Actions & { sample: SampleRow | null }) {
  return sample ? <PromoteForm key={sample.id} sample={sample} {...actions} /> : null;
}

function PromoteForm(props: Actions & { sample: SampleRow }) {
  const toast = useApp((st) => st.toast);
  const undo = useUndo();
  const smp = props.sample;
  const local = (smp.tags ?? []).filter((x) => x.provenance === "local").map((x) => x.tag);
  const [chosen, setChosen] = useState(() => new Set(local));
  const [role, setRole] = useState<"vocal" | "sfx" | null>(null);
  const [needRole, setNeedRole] = useState<Array<"vocal" | "sfx">>([]);
  const [range, setRange] = useState<{ a: number; b: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const params = useMemo(() => chosen.size ? {
    sampleId: smp.id, tags: [...chosen], role, start: range?.a, end: range?.b,
  } : null, [smp.id, chosen, role, range]);

  // 预览必须同时通过批次生成和编辑通道的校验，切换勾选后旧批次不可用。
  const { data: info } = useDialogRead(params, async input => {
    const result = await call("tags.promoteBatch", input);
    await call("edits.preview", { batch: result.batch });
    return result;
  }, {
    loaded: result => {
      setError(null);
      if (!range) setRange({ a: result.start, b: result.end });
    },
    failed: e => {
      if (e instanceof CoreFailure && e.wire.args.reason === "role-required") {
        // 两个角色：列出来让用户选（先放第一个，确认前可改）
        const roles = e.wire.args.roles as Array<"vocal" | "sfx">;
        setNeedRole(roles);
        setRole(roles[0]!);
      } else setError(messageOf(e));
    },
  });
  const { busy, submit } = useDialogSubmit(smp.id, props.onClose);
  const apply = () => {
    if (!info) return;
    return submit(async () => {
      await call("edits.apply", { batch: info.batch });
      toast({ text: t("promote.done", { n: chosen.size }), action: { label: t("common.undo"), run: () => void undo().then(props.onDone) } });
      props.onDone();
    });
  };

  const scopeText = info ? (info.scope === "asset" ? t("promote.scopeAsset") : t(`ann.scope.${info.role}`)) : "";
  return (
    <DialogBox
      isOpen
      onClose={props.onClose}
      title={t("promote.title")}
      sub={<span data-user-data="">{smp.name}</span>}
      width={540}
      testId="promote-dialog"
      footer={
        <>
          <span className={s.grow} />
          <Button variant="flat" onPress={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" isPending={busy} isDisabled={!info} onPress={() => void apply()} data-testid="promote-apply">
            {t("promote.apply")}
          </Button>
        </>
      }
    >
      <Callout>{t("promote.note")}</Callout>
      <div className={s.form}>
        <span className={s.formLabel}>{t("ann.tags")}</span>
        <div>
          {local.map((tag) => (
            <Checkbox
              key={tag}
              isSelected={chosen.has(tag)}
              label={tag}
              onChange={(on) => {
                const n = new Set(chosen);
                if (on) n.add(tag);
                else n.delete(tag);
                setChosen(n);
              }}
            >
              <span data-user-data="">{tag}</span>
            </Checkbox>
          ))}
        </div>
        {needRole.length ? (
          <>
            <span className={s.formLabel}>{t("ann.scope")}</span>
            <div>
              <Segmented<"vocal" | "sfx">
                value={role ?? needRole[0]!}
                onChange={setRole}
                label={t("ann.scope")}
                testId="promote-role"
                options={needRole.map((r) => ({ id: r, label: t(`ann.scope.${r}`) }))}
              />
            </div>
          </>
        ) : null}
        {range ? (
          <>
            <span className={s.formLabel}>{t("ann.time")}</span>
            <div className={s.inline}>
              <TimeField value={range.a} label={t("sources.selStart")} onCommit={(v) => (v >= 0 && v < range.b ? (setRange({ ...range, a: v }), true) : false)} />
              <span>→</span>
              <TimeField value={range.b} label={t("sources.selEnd")} onCommit={(v) => (v > range.a ? (setRange({ ...range, b: v }), true) : false)} />
            </div>
          </>
        ) : null}
      </div>
      {error ? <Callout tone="bad">{error}</Callout> : null}
      {info ? (
        <Callout testId="promote-preview">
          {t("promote.preview", { scope: scopeText, a: clock(info.start), b: clock(info.end), tags: [...chosen].join(t("settings.subtitle.speakerSep")) })}
        </Callout>
      ) : null}
    </DialogBox>
  );
}
