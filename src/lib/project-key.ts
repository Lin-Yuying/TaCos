/**
 * design-final p08/02: the task prefix a new project's tasks are numbered with ("MICRO", like
 * MICRO-1). The dialog suggests the first word of the name, up to five letters; the person may
 * type their own, 2 to 10 capital letters or digits starting with a letter, unused in the workspace.
 */
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,9}$/;

export function suggestProjectKey(name: string, taken: Iterable<string>): string {
  const words = name.toUpperCase().replace(/[^A-Z0-9\s]+/g, " ").split(/\s+/).filter((word) => /^[A-Z]/.test(word));
  const first = words[0] ?? "";
  const letters = first.length >= 2 ? first.slice(0, 5) : words.map((word) => word[0]).join("").slice(0, 5);
  const base = PROJECT_KEY_PATTERN.test(letters) ? letters : "PRJ";
  const used = new Set([...taken].map((key) => key.toUpperCase()));
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base.slice(0, 10 - String(n).length)}${n}`;
  return key;
}

export function projectKeyError(key: string): string | null {
  return PROJECT_KEY_PATTERN.test(key) ? null : "Use 2 to 10 capital letters or digits, starting with a letter";
}
