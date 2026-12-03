import assert from "node:assert/strict";
import { issueReference, moveInlineTask } from "../src/lib/markdown";

const one = issueReference("QA-1", "a");
const two = issueReference("QA-2", "b");
const from = (block: number, issueId = "a", occurrence = 0) => ({ block, issueId, occurrence });

assert.deepEqual(
  moveInlineTask([`**Question:** ${one}`, "Alpha beta gamma"], from(0), { block: 1, offset: 11 })?.blocks,
  ["**Question:**", `Alpha beta ${one} gamma`],
);
assert.deepEqual(
  moveInlineTask([`**Question:** ${one}`, "Alpha beta gamma"], from(0), { boundary: 1 })?.blocks,
  ["**Question:**", one, "Alpha beta gamma"],
);
assert.deepEqual(
  moveInlineTask([one, "**Alpha beta**"], from(0), { block: 1, offset: 6 }),
  { blocks: [`**Alpha** ${one} **beta**`], removedAt: 0 },
);
assert.deepEqual(
  moveInlineTask([`${one} and ${one}`, "Next paragraph"], from(0, "a", 1), { block: 1, offset: 0 })?.blocks,
  [`${one} and`, `${one} Next paragraph`],
);
assert.deepEqual(
  moveInlineTask([`A ${one} B C`], from(0), { block: 0, offset: 10 })?.blocks,
  [`A B C ${one}`],
);
assert.deepEqual(
  moveInlineTask([one, `A ${two} B`], from(0), { block: 1, offset: 4 })?.blocks,
  [`A ${two} ${one} B`],
);
assert.equal(moveInlineTask([`A ${one} B`], from(0), { block: 0, offset: 3 }), null);
assert.equal(moveInlineTask([`\`\`\`text\n${one}\n\`\`\``, "B"], from(0), { block: 1, offset: 0 }), null);
console.log("Inline task moves preserve source ranges, styles, and duplicate references.");
