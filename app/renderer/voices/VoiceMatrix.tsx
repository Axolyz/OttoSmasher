import type { VoiceLibraryCount, VoiceLibraryGridRow, VoiceLibraryOverview } from "../api/types";
import { Tip } from "../components/Overlay";
import { Button } from "../components/Button";
import { t } from "../i18n";
import { DragSurface, useVoiceDrag } from "./VoiceDrag";
import { label } from "./voiceLibrary";
import s from "./VoiceLibrary.module.css";

// Presentation order only. The API's dotted phone keys stay intact (DECISIONS §13).
const halves = [
  [["k", "g", "k.y", "g.y"], ["s", "sh", "z", "j"], ["t", "ch", "ts", "d"], ["n", "n.y"]],
  [["h", "f", "b", "p", "h.y", "b.y", "p.y"], ["m", "m.y"], ["y"], ["r", "r.y"], ["w", "v"]],
];
const states = ["raw", "assembled", "pending", "missing"] as const;

function status(item?: VoiceLibraryCount) {
  return item?.raw ? "raw" : item?.assembled ? "assembled" : item?.suggestions ? "pending" : "missing";
}

export function CellButton({ overview, item, cell, selected, onPress }: {
  overview: VoiceLibraryOverview; item?: VoiceLibraryCount; cell: string; selected: boolean; onPress: () => void;
}) {
  const drags = useVoiceDrag();
  const pick = drags.picks[cell];
  const state = status(item);
  const pending = overview.pending.includes(cell);
  const empty = state === "missing" && overview.searched.includes(cell);
  const detail = pending ? t("voices.searching") : empty ? t("voices.legend.missing") : state === "missing" ? t("voices.unsearched") : t(`voices.${state}`);
  const title = detail + " · " + t("voices.matrixCounts", {
    sound: label(cell), retained: (item?.raw ?? 0) + (item?.assembled ?? 0), candidates: item?.suggestions ?? 0,
  });
  const tip = pick ? t("voices.matrixDrag", { name: pick.name }) : t("voices.matrixPick");
  return <DragSurface prepare={pick ? drags.prepare(pick.recording, pick) : undefined}>
    <Tip content={<>{title}<br />{tip}</>}>
      <Button onPress={onPress} variant={selected ? "primary" : "flat"} size="sm" aria-pressed={selected}
        aria-label={`${label(cell)}, ${detail}, ${tip}`} data-draggable={!!pick} data-empty={empty} aria-busy={pending} data-status={state} data-testid={`voice-cell-${cell}`}>
        <span data-user-data>{label(cell.split(">").at(-1)!)}</span>
      </Button>
    </Tip>
  </DragSurface>;
}

export function VoiceMatrix({ overview, selected, select }: {
  overview: VoiceLibraryOverview; selected: string; select: (cell: string) => void;
}) {
  const { grid, entries } = overview;
  const prefix = selected.slice(0, selected.indexOf(">") + 1);
  const target = selected.slice(prefix.length);
  const found = new Map(entries.map((row) => [row.key, row]));
  const byHead = new Map([...grid.rows, ...grid.extendedRows].map((row) => [row.head, row]));
  const cell = (sound: string) => {
    const key = prefix + sound;
    return <CellButton overview={overview} key={key} item={found.get(key)} cell={key} selected={selected === key} onPress={() => select(key)} />;
  };
  const matrixKeys = new Set([...grid.vowels, "N", "cl"]);
  const selectedVowel = target.split(".").at(-1);
  const tables = halves.map((groups, half) => {
    const columns = groups.flatMap((group) => group.map((head) => byHead.get(head))
      .filter((r): r is VoiceLibraryGridRow => !!r).map((row, i) => ({ ...row, divider: !i })));
    for (const col of columns) {
      matrixKeys.add(col.head);
      for (const key of col.cells) if (key) matrixKeys.add(key);
    }
    return <table className={s.grid} key={half} aria-label={t(prefix ? "voices.transitions" : "voices.pronunciations")}>
      <thead><tr>
        <td className={half ? s.repeated : undefined} />
        {columns.map(({ head, cells, divider }) =>
          <th scope="col" key={head} data-divider={divider} data-near={target === head || cells.includes(target)}>{cell(head)}</th>)}
      </tr></thead>
      <tbody>{grid.vowels.map((v, i) =>
        <tr key={v} data-near={selectedVowel === v}>
          <th scope="row" className={half ? s.repeated : undefined}>{half ? v : cell(v)}</th>
          {columns.map(({ head, cells, divider }) =>
            <td key={head} data-divider={divider} data-near={target === head || cells.includes(target)}>
              {cells[i] && cell(cells[i])}
            </td>)}
        </tr>
      )}</tbody>
    </table>;
  });

  // Extra columns and transition-only custom targets must remain reachable.
  const extra = new Set(grid.extras);
  for (const row of byHead.values()) {
    if (matrixKeys.has(row.head)) continue;
    extra.add(row.head);
    for (const key of row.cells) if (key) extra.add(key);
  }
  for (const item of entries) {
    if (item.key.startsWith(prefix) && item.key.includes(">") === !!prefix &&
        (item.listed || item.raw || item.assembled || item.suggestions)) extra.add(item.key.slice(prefix.length));
  }
  extra.add(target);
  const custom = [...extra].filter((key) => !matrixKeys.has(key));
  return <div className={s.matrix} data-testid="voice-matrix">
    <div className={s.tables}>{tables}</div>
    {custom.length > 0 && <div className={s.extra}><small>{t("voices.customShort")}</small>{custom.map(cell)}</div>}
  </div>;
}

export function MatrixLegend({ entries, transitions }: {
  entries: VoiceLibraryCount[]; transitions: boolean;
}) {
  const watched = transitions ? entries.filter((row) => row.listed && row.key.includes(">")) : [];
  return <div className={s.legend}>
    {watched.length > 0 && <span>{t("voices.trackedTransitions")}</span>}
    <span>{t("voices.emptyHint")}</span>
    {states.map((state) => <span key={state} data-status={state}>
      {t(`voices.legend.${state}`)}
      {watched.length > 0 && <b className="num">{watched.filter((item) => status(item) === state).length}</b>}
    </span>)}
  </div>;
}
