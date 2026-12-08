/**
 * Services offered in Add API. Each address was copied from the service's own docs on 2026-12-08;
 * check them there before changing one.
 * - baseUrl: the OpenAI-format address (Codex, Pi, OpenCode, WorkBuddy, inline edits).
 * - anthropicUrl: the Anthropic-format address as Claude Code's ANTHROPIC_BASE_URL takes it.
 * - keyUrl: the page where the service hands out keys. Local servers need no key.
 */
export type ModelPreset = {
  id: string;
  label: string;
  baseUrl: string;
  anthropicUrl: string;
  keyUrl: string;
  local?: boolean;
  /** Shown under the form: a note the service's docs make about its address. */
  note?: string;
};

export const SERVICE_PRESETS: ModelPreset[] = [
  // api-docs.deepseek.com; guides/anthropic_api
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", anthropicUrl: "https://api.deepseek.com/anthropic", keyUrl: "https://platform.deepseek.com/api_keys" },
  // platform.kimi.com/docs/guide/agent-support; guide/claude-code-kimi
  { id: "kimi", label: "Kimi", baseUrl: "https://api.moonshot.cn/v1", anthropicUrl: "https://api.moonshot.cn/anthropic", keyUrl: "https://platform.kimi.com/console/api-keys" },
  // docs.bigmodel.cn/cn/guide/develop/openai/introduction; develop/claude/introduction
  { id: "zhipu", label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", anthropicUrl: "https://open.bigmodel.cn/api/anthropic", keyUrl: "https://bigmodel.cn/usercenter/proj-mgmt/apikeys" },
  // help.aliyun.com/zh/model-studio/base-url: the shared Beijing address still works; Alibaba
  // recommends moving to the workspace's own address, which the person can paste over this one.
  {
    id: "qwen",
    label: "通义千问",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    anthropicUrl: "https://dashscope.aliyuncs.com/apps/anthropic",
    keyUrl: "https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key",
    note: "Alibaba recommends your workspace's own address ({WorkspaceId}.cn-beijing.maas.aliyuncs.com); paste it over these if you have one. The key must come from the same region.",
  },
  // openrouter.ai/docs/quickstart; guides/claude-code-integration (Bearer, not /api/v1)
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", anthropicUrl: "https://openrouter.ai/api", keyUrl: "https://openrouter.ai/settings/keys" },
  // platform.claude.com/docs/en/api/overview
  { id: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com/v1", anthropicUrl: "", keyUrl: "https://platform.claude.com/docs/en/get-api-key" },
  // developers.openai.com/api/reference/overview
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", anthropicUrl: "", keyUrl: "https://platform.openai.com/settings/organization/api-keys" },
];

export const LOCAL_PRESETS: ModelPreset[] = [
  // docs.ollama.com/api/openai-compatibility; api/anthropic-compatibility
  { id: "ollama", label: "Ollama", baseUrl: "http://localhost:11434/v1", anthropicUrl: "http://localhost:11434", keyUrl: "", local: true },
  // lmstudio.ai/docs/developer/openai-compat; anthropic-compat (default port 1234)
  { id: "lmstudio", label: "LM Studio", baseUrl: "http://localhost:1234/v1", anthropicUrl: "http://localhost:1234", keyUrl: "", local: true },
];

export const ALL_PRESETS = [...SERVICE_PRESETS, ...LOCAL_PRESETS];
