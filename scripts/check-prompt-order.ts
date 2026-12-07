// The prompt keeps what does not change in front, so a provider's prompt cache can reuse it:
// the system part is only TaCos's rules, the history follows, and the workspace snapshot goes
// last, beside the new message. API conversations carry the snapshot on the message answered.
// Run: npx tsx scripts/check-prompt-order.ts
import assert from "node:assert/strict";
import { agentMessages, flattenMessages, NEW_MESSAGE_HEADING, SNAPSHOT_HEADING, withSnapshot } from "../src/lib/ai";

const history = [
  { role: "user" as const, content: "earlier question" },
  { role: "assistant" as const, content: "earlier answer" },
];
const one = agentMessages({ message: "new question", history, context: "Open tasks: CORE-1" });
const two = agentMessages({ message: "new question", history, context: "Open tasks: CORE-1, CORE-2" });
assert.equal(one[0].content, two[0].content, "the system part does not change with the workspace");
assert.ok(!one[0].content.includes("CORE-1"), "the snapshot is not in the system part");
const flat = flattenMessages(one);
assert.ok(flat.body.indexOf("earlier answer") < flat.body.indexOf(SNAPSHOT_HEADING), "history comes before the snapshot");
assert.ok(flat.body.indexOf(SNAPSHOT_HEADING) < flat.body.indexOf(NEW_MESSAGE_HEADING) && flat.body.endsWith("new question"), "the message comes last");
assert.equal((flat.body.match(new RegExp(NEW_MESSAGE_HEADING, "g")) ?? []).length, 1, "one message heading");
const plain = flattenMessages(agentMessages({ message: "hi" }));
assert.equal(plain.body, `${NEW_MESSAGE_HEADING}\nhi`, "no snapshot, no snapshot heading");
const api = withSnapshot([{ role: "system", content: "rules" }, ...history, { role: "user", content: "new question" }], "Open tasks: CORE-1");
assert.equal(api[2].content, "earlier answer", "API history is unchanged");
assert.ok(api.at(-1)!.content.startsWith(SNAPSHOT_HEADING) && api.at(-1)!.content.endsWith("new question"), "API snapshot rides on the last message");
console.log("check-prompt-order: pass");
