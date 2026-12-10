import { hasKey, t } from "../i18n";

export function issueText(issue: string): string {
  const key = `voicebank.issue.${issue}`;
  return hasKey(key) ? t(key) : t("voicebank.issue.unspecified", { issue });
}

export function reviewerLabel(actor: string, session?: string): string {
  if (actor === "agent" && session) return t("voicebank.reviewerSession", { session });
  return t(actor === "agent" ? "voicebank.reviewerAgent" : actor === "script" ? "voicebank.reviewerScript" : "voicebank.reviewerHuman");
}
