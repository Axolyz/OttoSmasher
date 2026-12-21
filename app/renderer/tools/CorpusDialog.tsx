import { useEffect, useState } from "react";
import { call, type Result } from "../api/core";
import { DialogBox } from "../components/Overlay";
import { t } from "../i18n";
import { ClipTable } from "./CorpusWorkbench";
import { VoicebankExport } from "./VoicebankExport";
import { reportError, type TrainingTarget } from "./VoicebankTypes";
import s from "./Tools.module.css";

export function CorpusDialog({ ids, close }: { ids: string[]; close: () => void }) {
  const [source, setSource] = useState<Result<"voicebanks.selection">>();
  useEffect(() => {
    let current = true;
    void call("voicebanks.selection", { ids }).then((value) => {
      if (current) setSource(value);
    }, (error) => {
      if (current) { close(); reportError(error); }
    });
    return () => { current = false; };
  }, [ids, close]);
  return <DialogBox isOpen title={t("voicebank.direct")} sub={t("voicebank.temporary", { n: ids.length })}
    onClose={close} width={900} testId="corpus-dialog">
    {source ? <Selection source={source} ids={ids} /> : t("common.loading")}
  </DialogBox>;
}

function Selection({ source, ids }: { source: Result<"voicebanks.selection">; ids: string[] }) {
  const [target, setTarget] = useState<TrainingTarget>("wav");
  const [editing, setEditing] = useState(false);
  const [project, setProject] = useState({ id: source.snapshot, version: 1, clips: source.clips });
  const edits = project.clips.flatMap((clip, index) => {
    const original = source.clips[index]!;
    const { id, text, speaker, excluded } = clip;
    return clip === original ? [] : [{ id, excluded,
      ...(text === original.text ? {} : { text }),
      ...(speaker === original.speaker ? {} : { speaker }),
    }];
  });
  return <div className={s.workspace}>
    <VoicebankExport project={project} target={target} onTarget={setTarget} disabled={editing}
      selection={{ ids, snapshot: source.snapshot, edits }} />
    <ClipTable project={project} busy={false} onEditing={setEditing} update={async (patch) => {
      const changes = new Map((patch.clip ? [patch.clip] : patch.clips ?? []).map((clip) => [clip.id, clip]));
      setProject((old) => ({ ...old, version: old.version + 1,
        clips: old.clips.map((clip) => changes.has(clip.id) ? { ...clip, ...changes.get(clip.id) } : clip),
      }));
      return true;
    }} />
  </div>;
}
