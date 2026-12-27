// H-COLLAB-11: start the due-date reminder scheduler when the Node server boots.
// #80: the automation due scheduler is the second (and only other) in-process interval.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // U-12: keep a bounded operations log that the diagnostics bundle can export.
  const { recordServerEvent } = await import("./lib/ops/server-log");
  const { appVersion } = await import("./lib/ops/version");
  recordServerEvent("info", "server started", {
    version: appVersion(),
    mode: process.env.TACOS_SERVER_MODE === "1" ? "server" : "desktop",
  });
  const { warmHarnessDetectCache }=await import("./lib/harness/detect-bin");
  await warmHarnessDetectCache().catch((err) => console.error("harness detect warmup failed", err));
  const { failInterruptedRuns } = await import("./lib/runner/hub");
  await failInterruptedRuns().catch((err) => console.error("failed to clean interrupted runs", err));
  const { clearChatTurns } = await import("./lib/agent-threads");
  await clearChatTurns().catch((err) => console.error("failed to clear chat turns", err));
  const { isServerMode } = await import("./lib/server-mode");
  if (isServerMode() && process.env.TACOS_DISABLE_COLLAB !== "1") {
    const { startCollabServer } = await import("./lib/collab/server");
    // Documents still save the old way if the socket cannot start.
    await startCollabServer().catch((err) => console.error("collab socket did not start", err));
  }
  const {startStorageMaintenance}=await import("./lib/permanent-cleanup");startStorageMaintenance();
  if (process.env.TACOS_DISABLE_AUTOMATIONS !== "1") {
    const { startAutomationScheduler } = await import("./lib/automations/scheduler");
    startAutomationScheduler();
  }
  if (process.env.TACOS_DISABLE_REMINDERS === "1") return;
  const { startDueReminderScheduler } = await import("./lib/issues");
  startDueReminderScheduler();
}
