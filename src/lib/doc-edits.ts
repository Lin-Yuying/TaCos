import { TacosError } from "./tacos-error";

export type DocEdit = { find: string; replace: string };

const MAX_EDITS = 50;
const MAX_DOC_CHARS = 500_000;

/**
 * Change named passages and nothing else. Each find must match exactly once, so an edit can
 * never land somewhere the Agent did not mean. One bad edit leaves the document untouched.
 */
export function applyDocEdits(doc: string, edits: DocEdit[]): string {
  if (!edits.length) throw new TacosError("Pass at least one edit");
  if (edits.length > MAX_EDITS) throw new TacosError(`Pass at most ${MAX_EDITS} edits per call`, 400);
  let next = doc;
  edits.forEach((edit, index) => {
    const label = edits.length > 1 ? `Edit ${index + 1}: ` : "";
    if (!edit.find) throw new TacosError(`${label}find is empty`);
    if (edit.find.length > MAX_DOC_CHARS || edit.replace.length > MAX_DOC_CHARS) {
      throw new TacosError(`${label}edit exceeds document size limit`, 400);
    }
    const first = next.indexOf(edit.find);
    if (first < 0) {
      throw new TacosError(`${label}this text is not in the document; read it again with get_doc`, 409);
    }
    if (next.indexOf(edit.find, first + 1) >= 0) {
      throw new TacosError(`${label}this text appears more than once; include more of the text around it`, 409);
    }
    const updated = next.slice(0, first) + edit.replace + next.slice(first + edit.find.length);
    if (updated.length > MAX_DOC_CHARS) {
      throw new TacosError(`${label}resulting document exceeds size limit`, 400);
    }
    next = updated;
  });
  return next;
}
