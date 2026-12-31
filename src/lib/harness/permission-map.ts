import type { ApprovalMode } from "./types";

/**
 * Strategy B — Native Permission Mapping across all Mode 2 harnesses.
 * Maps TaCos's Ask / Auto / Full posture (plus readOnly for proactive runs) into each
 * harness's native permission flags while TaCos continues to enforce mandatory confirmation
 * on all `tacos.*` delete tools in `/api/agent/tools`.
 */

export function claudePermissionFlags(approval: ApprovalMode, readOnly?: boolean, sharedSandbox?: boolean): string[] {
  if (readOnly) {
    return ["--tools", "Read,Glob,Grep", "--permission-mode", "plan"];
  }
  const effective: ApprovalMode = sharedSandbox && approval === "full" ? "auto" : approval;
  if (effective === "full") {
    return ["--permission-mode", "bypassPermissions"];
  }
  if (effective === "auto") {
    return ["--permission-mode", "acceptEdits"];
  }
  // ask: read-only native tools run smoothly; TaCos MCP writes wait for approval cards.
  return ["--permission-mode", "default"];
}

export function opencodePermissionMap(approval: ApprovalMode, readOnly?: boolean, sharedSandbox?: boolean): Record<string, "allow" | "ask" | "deny"> {
  if (readOnly) {
    return {
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      edit: "deny",
      bash: "deny",
      write: "deny",
      "tacos_*": "allow",
      "*": "deny",
    };
  }
  const effective: ApprovalMode = sharedSandbox && approval === "full" ? "auto" : approval;
  if (effective === "full") {
    return {
      edit: "allow",
      bash: "allow",
      write: "allow",
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      "tacos_*": "allow",
      "*": "allow",
    };
  }
  if (effective === "auto") {
    return {
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      edit: "allow",
      write: "allow",
      bash: "allow",
      "tacos_*": "allow",
    };
  }
  // ask: allow safe inspection + TaCos MCP (which mediates writes with cards); guard host writes.
  return {
    read: "allow",
    glob: "allow",
    grep: "allow",
    list: "allow",
    edit: "deny",
    write: "deny",
    bash: "deny",
    "tacos_*": "allow",
    "*": "deny",
  };
}

export function codebuddyPermissionFlags(approval: ApprovalMode, readOnly?: boolean, sharedSandbox?: boolean): string[] {
  if (readOnly) {
    return ["--tools", "DeferExecuteTool", "--permission-mode", "bypassPermissions", "-y"];
  }
  const effective: ApprovalMode = sharedSandbox && approval === "full" ? "auto" : approval;
  if (effective === "full") {
    return ["--permission-mode", "bypassPermissions", "-y"];
  }
  if (effective === "auto") {
    return ["--permission-mode", "acceptEdits", "-y"];
  }
  return ["--permission-mode", "default"];
}

export function dshPermissionMode(approval: ApprovalMode, readOnly?: boolean, sharedSandbox?: boolean): string {
  if (readOnly) return "read-only";
  const effective: ApprovalMode = sharedSandbox && approval === "full" ? "auto" : approval;
  if (effective === "full") return "danger-full-access";
  if (effective === "auto") return "workspace-write";
  return "read-only";
}
