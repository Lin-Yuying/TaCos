/**
 * Unified emoji catalog & Feishu/Discord-style reaction types shared by:
 * - Project Message Board
 * - Task comments
 * - Document comments (sidebar + inline card)
 * - Project Overview comments (sidebar + inline card)
 * - Project / Document icon pickers
 */

export type ReactionReactor = {
  id: string;
  name: string;
  isAgent?: boolean;
};

export type ReactionSummary = {
  emoji: string;
  count: number;
  mine: boolean;
  users: ReactionReactor[];
};

export type EmojiEntry = {
  emoji: string;
  label: string;
  keywords: string;
};

export type EmojiCategory = {
  id: string;
  label: string;
  icon: string;
  items: EmojiEntry[];
};

export const QUICK_REACTIONS = ["👍", "✅", "👀", "🎉", "❤️"] as const;

export const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: "collab",
    label: "Collaboration",
    icon: "👍",
    items: [
      { emoji: "👍", label: "Thumbs up", keywords: "thumbs up ok agree good yes 赞 同意 好的 收到" },
      { emoji: "✅", label: "Acknowledged", keywords: "check done ok ack read 已读 确认 完成 收到" },
      { emoji: "👀", label: "Looking", keywords: "eyes look review watching 看 关注 查收 审阅" },
      { emoji: "🎉", label: "Celebrate", keywords: "party tada celebrate congrats 庆祝 棒 恭喜" },
      { emoji: "❤️", label: "Heart", keywords: "heart love like 喜欢 爱心 感谢" },
      { emoji: "🙌", label: "Raise hands", keywords: "hands hooray awesome cheers 欢呼 太棒了" },
      { emoji: "🔥", label: "Fire", keywords: "fire hot great lit 火 热 强" },
      { emoji: "🚀", label: "Ship it", keywords: "rocket launch ship fast 发布 启动 推进" },
      { emoji: "💯", label: "100", keywords: "100 perfect exact 满分 完全同意" },
      { emoji: "📌", label: "Pinned", keywords: "pin important note 置顶 重点 标记" },
      { emoji: "🤝", label: "Agreed", keywords: "handshake deal align 合作 达成一致" },
      { emoji: "🙏", label: "Thanks", keywords: "thanks please appreciate 谢谢 辛苦 拜托" },
    ],
  },
  {
    id: "faces",
    label: "Expressions",
    icon: "😄",
    items: [
      { emoji: "😄", label: "Smile", keywords: "smile happy grin 开心 笑" },
      { emoji: "😂", label: "Laugh", keywords: "joy laugh lol haha 哈哈 笑哭" },
      { emoji: "🥲", label: "Smiling tear", keywords: "tear bittersweet ok 微笑流泪 哭笑不得" },
      { emoji: "🤔", label: "Thinking", keywords: "think question hmm 思考 疑问 想想" },
      { emoji: "😮", label: "Surprised", keywords: "wow surprised oh 惊讶 哇" },
      { emoji: "😎", label: "Cool", keywords: "cool sunglasses nice 酷 稳" },
      { emoji: "🫡", label: "Salute", keywords: "salute roger copy 收到 敬礼 遵命" },
      { emoji: "🤯", label: "Mind blown", keywords: "mind blown wow 震撼 离谱" },
      { emoji: "🥳", label: "Party face", keywords: "party celebrate happy 庆祝 派对" },
      { emoji: "😅", label: "Sweat smile", keywords: "sweat awkward haha 汗 尴尬" },
      { emoji: "😭", label: "Cry", keywords: "cry sad sob 哭 难过" },
      { emoji: "🫶", label: "Heart hands", keywords: "heart hands love thanks 比心 感谢" },
    ],
  },
  {
    id: "work",
    label: "Research & Dev",
    icon: "🧪",
    items: [
      { emoji: "🐛", label: "Bug", keywords: "bug issue error defect 缺陷 报错 问题" },
      { emoji: "🧪", label: "Experiment", keywords: "lab test experiment assay 实验 测试 验证" },
      { emoji: "🛠️", label: "Tools", keywords: "build fix tool wrench 修复 构建 工具" },
      { emoji: "📦", label: "Package", keywords: "package artifact deliver release 产物 打包 交付" },
      { emoji: "🔍", label: "Investigate", keywords: "search inspect investigate 排查 检索 检查" },
      { emoji: "⚡", label: "Fast", keywords: "bolt fast perf quick 提速 性能 闪电" },
      { emoji: "🚧", label: "WIP", keywords: "wip construction blocked 进行中 施工 阻塞" },
      { emoji: "♻️", label: "Refactor", keywords: "recycle refactor clean 重构 清理 循环" },
      { emoji: "📈", label: "Metrics", keywords: "chart up metric data 指标 趋势 上涨" },
      { emoji: "🧬", label: "Genomics", keywords: "dna gene bio 基因 生物 组学" },
      { emoji: "🧫", label: "Culture", keywords: "petri dish cell media 培养基 细胞 湿实验" },
      { emoji: "🔬", label: "Microscope", keywords: "microscope research science 科研 文献 显微镜" },
    ],
  },
  {
    id: "symbols",
    label: "Markers",
    icon: "⭐",
    items: [
      { emoji: "⭐", label: "Star", keywords: "star favorite highlight 收藏 重点 星标" },
      { emoji: "💡", label: "Idea", keywords: "idea bulb tip insight 想法 灵感 建议" },
      { emoji: "⚠️", label: "Warning", keywords: "warning caution alert risk 警告 风险 注意" },
      { emoji: "❓", label: "Question", keywords: "question ask unsure 问题 疑问 确认" },
      { emoji: "💬", label: "Discuss", keywords: "comment chat discuss 讨论 留言" },
      { emoji: "📎", label: "Attachment", keywords: "clip attach file 附件 文件" },
      { emoji: "🔒", label: "Locked", keywords: "lock private freeze 锁定 冻结 私有" },
      { emoji: "🎯", label: "Target", keywords: "target goal focus 目标 靶点 命中" },
      { emoji: "🏆", label: "Trophy", keywords: "trophy win milestone 里程碑 达成 奖杯" },
      { emoji: "🧩", label: "Module", keywords: "puzzle plugin module 插件 模块 拼图" },
      { emoji: "⏳", label: "Waiting", keywords: "hourglass waiting pending 等待 排队" },
      { emoji: "✨", label: "Sparkles", keywords: "sparkles magic ai polish 亮点 润色" },
    ],
  },
  {
    id: "people",
    label: "Gestures & Agents",
    icon: "🤖",
    items: [
      { emoji: "👏", label: "Clap", keywords: "clap bravo applause 鼓掌 厉害" },
      { emoji: "✌️", label: "Peace", keywords: "peace victory yeah 耶 胜利" },
      { emoji: "👌", label: "OK", keywords: "ok fine good 没问题 好的" },
      { emoji: "🤞", label: "Fingers crossed", keywords: "luck hope cross 祝好运 期待" },
      { emoji: "💪", label: "Strong", keywords: "muscle strong go 加油 给力" },
      { emoji: "🧠", label: "Brain", keywords: "brain smart memory 思考 记忆 模型" },
      { emoji: "🙋", label: "Volunteer", keywords: "raise hand volunteer me 我来 认领" },
      { emoji: "🧑‍💻", label: "Developer", keywords: "dev engineer code 开发 工程师" },
      { emoji: "🤖", label: "Agent", keywords: "robot bot agent ai 智能体 机器人" },
      { emoji: "👾", label: "Daemon", keywords: "alien daemon runner 后台 进程" },
      { emoji: "🐺", label: "Wolf", keywords: "wolf team 狼 团队" },
      { emoji: "🐙", label: "Octopus", keywords: "octopus multi parallel 多线程 并发" },
    ],
  },
  {
    id: "objects",
    label: "Objects",
    icon: "📝",
    items: [
      { emoji: "🌮", label: "Taco", keywords: "taco tacos 塔可" },
      { emoji: "☕", label: "Coffee", keywords: "coffee break 咖啡 休息" },
      { emoji: "🍵", label: "Tea", keywords: "tea matcha 茶 喝茶" },
      { emoji: "🍕", label: "Pizza", keywords: "pizza food 披萨" },
      { emoji: "🎈", label: "Balloon", keywords: "balloon fun 气球" },
      { emoji: "🎁", label: "Gift", keywords: "gift release present 礼物" },
      { emoji: "🔔", label: "Notify", keywords: "bell notify alert 通知 提醒" },
      { emoji: "📣", label: "Announce", keywords: "megaphone broadcast announce 广播 公告" },
      { emoji: "🗂️", label: "Folder", keywords: "folder project docs 项目 文件夹 归档" },
      { emoji: "📝", label: "Note", keywords: "memo note doc 文档 笔记" },
      { emoji: "🧭", label: "Compass", keywords: "compass roadmap plan 方向 规划" },
      { emoji: "🛡️", label: "Shield", keywords: "shield security guard 安全 审查 护栏" },
    ],
  },
];

export const ALL_EMOJI_ENTRIES: EmojiEntry[] = EMOJI_CATEGORIES.flatMap((c) => c.items);
const KNOWN_SET = new Set(ALL_EMOJI_ENTRIES.map((e) => e.emoji));
const EMOJI_LABEL_MAP = new Map(ALL_EMOJI_ENTRIES.map((e) => [e.emoji, e.label]));

export function emojiLabel(emoji: string): string {
  return EMOJI_LABEL_MAP.get(emoji) ?? emoji;
}

/** Accept any curated emoji or a short single-emoji Unicode sequence (<= 16 code units, no ASCII letters/spaces). */
export function isAllowedReactionEmoji(raw: string): boolean {
  const emoji = raw.trim();
  if (!emoji || emoji.length > 16) return false;
  if (KNOWN_SET.has(emoji)) return true;
  if (/[\sA-Za-z0-9<>'"&\\/]/.test(emoji)) return false;
  return /\p{Extended_Pictographic}/u.test(emoji);
}

/**
 * Format inline reactor names like Feishu / Lark:
 * - Up to `maxInline` names: "Alex Chen, 文献审查官, 订阅补漏手"
 * - More than `maxInline`: "Alex Chen, 文献审查官, 订阅补漏手, 陈政临 等 6 人" (or "+2" in English)
 */
export function formatReactorNames(
  users: ReactionReactor[],
  opts: { maxInline?: number; locale?: string } = {}
): string {
  const maxInline = opts.maxInline ?? 4;
  if (users.length === 0) return "";
  const names = users.map((u) => u.name.trim() || "Member");
  if (names.length <= maxInline) return names.join(", ");
  const head = names.slice(0, maxInline).join(", ");
  return opts.locale === "zh" ? `${head} 等 ${names.length} 人` : `${head} +${names.length - maxInline}`;
}
