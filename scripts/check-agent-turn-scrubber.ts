/**
 * Regression check for right-edge AgentTurnScrubber grouping, markdown cleanup, and live reply pairing.
 * Run: npx tsx scripts/check-agent-turn-scrubber.ts
 */
import assert from "node:assert/strict";
import { buildTurnScrubberModel, cleanTurnPreview, type ScrubberSourceMessage } from "../src/components/agent-turn-scrubber";

// 1. Markdown & attachment cleanup produces clean readable previews
assert.equal(
  cleanTurnPreview("### 标题\n- **加粗** 和 `code` 以及 [链接](https://example.com)\n```ts\nconst x = 1;\n```", false),
  "标题 加粗 和 code 以及 链接 [code]"
);

// 2. Short & medium threads stay flat dots (<= 10 turns)
const fiveTurns: ScrubberSourceMessage[] = [];
for (let i = 1; i <= 5; i++) {
  fiveTurns.push(
    { id: `u${i}`, role: "user", content: `第 ${i} 个问题`, createdAt: `2026-12-30T10:0${i}:00Z` },
    { id: `a${i}`, role: "assistant", content: `第 ${i} 个回复内容`, createdAt: `2026-12-30T10:0${i}:20Z` }
  );
}
const flat = buildTurnScrubberModel(fiveTurns);
assert.equal(flat.turns.length, 5);
assert.equal(flat.items.length, 5);
assert.ok(flat.items.every((item) => item.kind === "turn"), "<= 10 turns keep individual dots");
assert.equal(flat.turns[2]?.reply, "第 3 个回复内容");

// 3. Long threads (> 10 turns) fold older turns into session capsules while keeping 8 recent dots
const longMessages: ScrubberSourceMessage[] = [];
// Session 1: 3 turns around 10:00
for (let i = 1; i <= 3; i++) {
  longMessages.push(
    { id: `s1-u${i}`, role: "user", content: `第一阶段问题 ${i}`, createdAt: `2026-12-28T10:0${i}:00Z` },
    { id: `s1-a${i}`, role: "assistant", content: `第一阶段回复 ${i}`, createdAt: `2026-12-28T10:0${i}:30Z` }
  );
}
// Session 2: 3 turns 2 hours later (gap > 30m -> new capsule)
for (let i = 1; i <= 3; i++) {
  longMessages.push(
    { id: `s2-u${i}`, role: "user", content: `第二阶段优化方案 ${i}`, createdAt: `2026-12-28T12:0${i}:00Z` },
    { id: `s2-a${i}`, role: "assistant", content: `第二阶段答复 ${i}`, createdAt: `2026-12-28T12:0${i}:30Z` }
  );
}
// Recent 8 turns (next day -> individual dots)
for (let i = 1; i <= 8; i++) {
  longMessages.push(
    { id: `r-u${i}`, role: "user", content: `近期提问 ${i}`, createdAt: `2026-12-29T09:0${i}:00Z` },
    { id: `r-a${i}`, role: "assistant", content: `近期答复 ${i}`, createdAt: `2026-12-29T09:0${i}:30Z` }
  );
}
// Live streaming reply appends cleanly to the final turn
const streaming: ScrubberSourceMessage = {
  id: "streaming-1",
  role: "assistant",
  content: "正在补充流式回答",
  createdAt: "2026-12-29T09:08:45Z",
};
const grouped = buildTurnScrubberModel(longMessages, streaming, "默认标题");
assert.equal(grouped.turns.length, 14);
const groupItems = grouped.items.filter((item) => item.kind === "group");
const dotItems = grouped.items.filter((item) => item.kind === "turn");
assert.equal(groupItems.length, 2, "two distinct earlier time sessions fold into two vertical capsules");
assert.equal(dotItems.length, 8, "most recent 8 turns stay individual dots");
assert.equal(groupItems[0]!.turns.length, 3);
assert.equal(groupItems[1]!.turns.length, 3);
assert.ok(grouped.turns[13]!.reply.includes("正在补充流式回答"), "live reply merges onto last turn");

console.log("check-agent-turn-scrubber: pass");
