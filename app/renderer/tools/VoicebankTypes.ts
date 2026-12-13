import { CoreFailure } from "../api/core";
import { errorText, t } from "../i18n";
import { useApp } from "../state/store";
import type { Commands } from "../api/types";

export type VoicebankProject = Commands["voicebanks.get"]["result"];
export type ProjectSummary = Commands["voicebanks.list"]["result"][number];
export type ProjectKind = VoicebankProject["kind"];
export type ProjectPatch = Omit<Commands["voicebanks.update"]["params"], "id" | "version">;
export type VoicebankSlot = VoicebankProject["slots"][number];
export type VoicebankCandidate = VoicebankSlot["candidates"][number];
export type UtauSearchOptions = VoicebankProject["searchOptions"];
export type TrainingClip = VoicebankProject["clips"][number];
export const TARGETS = ["wav", "wav-text", "gpt-sovits", "so-vits-svc"] as const;
export type TrainingTarget = typeof TARGETS[number];

export interface WorkbenchProps {
  project: VoicebankProject;
  busy: boolean;
  update: (patch: ProjectPatch, version?: number) => Promise<VoicebankProject | null>;
  collect?: () => void;
  search?: (options: UtauSearchOptions) => void;
}

export function reportError(error: unknown): void {
  useApp.getState().toast({ text: error instanceof CoreFailure ? errorText(error.wire) : t("voicebank.failed"), tone: "error" });
}
