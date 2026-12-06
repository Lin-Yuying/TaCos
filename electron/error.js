const params = new URLSearchParams(window.location.search);
const retry = document.getElementById("retry");
const retryLabel = document.getElementById("retry-label");
const change = document.getElementById("change");
const logs = document.getElementById("logs");

// The raw error names the address it failed on; hovering it shows the address and the log file.
const url = params.get("url") || "unknown";
const reason = params.get("reason") || "Connection failed";
document.getElementById("reason").textContent = reason.includes(url.replace(/^https?:\/\//, "")) ? reason : `${reason} · ${url}`;
const logPath = params.get("log");
document.querySelector(".reason").title = logPath ? `${url}\nLog: ${logPath}` : url;

retry.addEventListener("click", async () => {
  retry.disabled = true;
  retryLabel.textContent = "Retrying…";
  const result = await window.tacosDesktop.retry();
  if (result && result.ok === false) {
    retry.disabled = false;
    retryLabel.textContent = "Retry";
  }
});

change.addEventListener("click", async () => {
  change.disabled = true;
  await window.tacosDesktop.changeServer();
});

logs.addEventListener("click", async () => {
  await window.tacosDesktop.openLogs();
});
