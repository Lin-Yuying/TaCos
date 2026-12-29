import type { Candidate } from "@/lib/org/assignees";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Translates backend Candidate display names ("You", "My agent") without altering stored/API data. */
export function translateCandidateName(candidate: Pick<Candidate, "kind" | "name" | "personalOf">, t: Translate): string {
  if (candidate.kind === "person" && candidate.name === "You") return t("You");
  if (candidate.kind === "agent" && candidate.personalOf && candidate.name === "My agent") return t("My agent");
  return candidate.name;
}

/** Translates backend Candidate notes ("Managed by you", "Leader ...", "Codex · on your Mac", etc.) in UI. */
export function translateCandidateNote(note: string | null | undefined, t: Translate): string | null {
  if (!note) return null;
  if (note === "Managed by you") return t("Managed by you");
  if (note === "Paused · no manager") return t("Paused · no manager");
  if (note === "Model API") return t("Model API");
  const managed = /^Managed by (.+)$/.exec(note);
  if (managed) return t("Managed by {name}", { name: managed[1] });
  const leader = /^Leader (.+)$/.exec(note);
  if (leader) return t("Leader {name}", { name: leader[1] });
  const notifies = /^Notifies (.+), no run$/.exec(note);
  if (notifies) return t("Notifies {name}, no run", { name: notifies[1] });
  const onMac = /^(.+) · on your Mac$/.exec(note);
  if (onMac) return t("{harness} · on your Mac", { harness: t(onMac[1]) });
  const onComputer = /^(.+) · on your computer$/.exec(note);
  if (onComputer) return t("{harness} · on your computer", { harness: t(onComputer[1]) });
  return note;
}

/** Translates standard English tool approval prompts ("Allow tool \"create_tasks\"?") in UI. */
export function translateApprovalMessage(message: string, t: Translate): string {
  const allowTool = /^Allow tool "([^"]+)"\?$/.exec(message.trim());
  if (allowTool) return t('Allow tool "{name}"?', { name: allowTool[1] });
  if (message.trim() === "Allow this tool call?") return t("Allow this tool call?");
  return message;
}
