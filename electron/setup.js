const form = document.getElementById("form");
const input = document.getElementById("server");
const button = document.getElementById("submit");
const errorEl = document.getElementById("error");
const historyEl = document.getElementById("recent");
const historyList = document.getElementById("recent-list");
const menu = document.getElementById("server-menu");

const HISTORY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>';

let history = [];
let suggestions = [];
let activeIndex = -1;

function closeMenu() {
  menu.hidden = true;
  menu.replaceChildren();
  input.setAttribute("aria-expanded", "false");
  activeIndex = -1;
}

function paintActive() {
  const items = menu.querySelectorAll(".item");
  items.forEach((item, i) => item.setAttribute("aria-selected", String(i === activeIndex)));
  if (activeIndex >= 0) items[activeIndex]?.scrollIntoView({ block: "nearest" });
}

// The field already holds a remembered address after launch, so clicking it should show
// everything again rather than filter down to the one value it happens to contain.
function matching() {
  const typed = input.value.trim();
  const query = typed.toLowerCase();
  if (!typed || history.includes(typed)) return history;
  return history.filter((url) => url.toLowerCase().includes(query));
}

function openMenu() {
  suggestions = matching();
  if (suggestions.length === 0) {
    closeMenu();
    return;
  }
  menu.replaceChildren(
    ...suggestions.map((url) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "item";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      item.title = url;
      const label = document.createElement("span");
      label.textContent = url;
      item.append(label);
      // Keep the caret in the field: otherwise blur closes the menu before the click lands.
      item.addEventListener("mousedown", (event) => event.preventDefault());
      item.addEventListener("click", () => choose(url));
      return item;
    })
  );
  activeIndex = -1;
  menu.hidden = false;
  input.setAttribute("aria-expanded", "true");
}

function choose(url) {
  input.value = url;
  closeMenu();
  input.focus();
  input.setSelectionRange(url.length, url.length);
}

function renderHistory(items) {
  history = Array.isArray(items) ? items.filter((value) => typeof value === "string" && value) : [];
  historyList.replaceChildren(
    ...history.map((url) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.innerHTML = HISTORY_ICON;
      chip.append(url);
      chip.title = `Use ${url}`;
      chip.addEventListener("click", () => choose(url));
      return chip;
    })
  );
  historyEl.hidden = history.length === 0;
  closeMenu();
}

async function init() {
  const saved = await window.tacosDesktop.getServerUrl();
  input.value = saved || "http://localhost:3000";
  try {
    renderHistory(await window.tacosDesktop.getServerHistory());
  } catch {
    /* an older shell without history support still connects fine */
  }
}

input.addEventListener("click", openMenu);
input.addEventListener("input", openMenu);
input.addEventListener("blur", closeMenu);

input.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (!menu.hidden) {
      event.preventDefault();
      closeMenu();
    }
    return;
  }
  if (event.key === "Tab") {
    closeMenu();
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (menu.hidden) openMenu();
    if (menu.hidden) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    activeIndex = (activeIndex + step + suggestions.length) % suggestions.length;
    paintActive();
    return;
  }
  if (event.key === "Enter" && !menu.hidden && activeIndex >= 0) {
    event.preventDefault();
    choose(suggestions[activeIndex]);
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  console.log("[setup] submit", event.submitter && event.submitter.id);
  if (button.disabled) return;
  closeMenu();
  errorEl.textContent = "";
  button.disabled = true;
  button.textContent = "Connecting…";
  try {
    const result = await window.tacosDesktop.connect(input.value);
    if (!result.ok) {
      errorEl.textContent = result.error;
      button.disabled = false;
      button.textContent = "Connect";
    }
  } catch {
    errorEl.textContent = "Something went wrong while connecting.";
    button.disabled = false;
    button.textContent = "Connect";
  }
});

const sshForm = document.getElementById("ssh-form");
const sshTarget = document.getElementById("ssh-target");
const sshPort = document.getElementById("ssh-port");
const sshError = document.getElementById("ssh-error");
const sshSubmit = document.getElementById("ssh-submit");
const sshKeyButton = document.getElementById("ssh-key");
const sshKeyText = document.getElementById("ssh-key-text");
const sshHistoryEl = document.getElementById("ssh-recent");
const sshHistoryList = document.getElementById("ssh-history-list");
const sshClearHistory = document.getElementById("ssh-clear-history");

function renderSshHistory(items) {
  const history = Array.isArray(items)
    ? items.filter(
        (value) =>
          value &&
          typeof value.target === "string" &&
          value.target &&
          Number.isInteger(Number(value.remotePort)) &&
          Number(value.remotePort) > 0 &&
          Number(value.remotePort) <= 65535
      )
    : [];
  sshHistoryList.replaceChildren(
    ...history.map(({ target, remotePort }) => {
      const port = Number(remotePort);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.textContent = `${target} · ${port}`;
      chip.title = `Connect to ${target} on port ${port}`;
      chip.addEventListener("click", () => {
        sshTarget.value = target;
        sshPort.value = String(port);
        sshTarget.focus();
      });
      return chip;
    })
  );
  sshHistoryEl.hidden = history.length === 0;
}

async function initSsh() {
  const [saved, history] = await Promise.all([
    window.tacosDesktop.getSshConfig(),
    window.tacosDesktop.getSshHistory(),
  ]);
  renderSshHistory(history);
  if (!saved) return;
  sshTarget.value = saved.target;
  sshPort.value = String(saved.remotePort);
}

sshForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sshSubmit.disabled) return;
  sshError.textContent = "";
  sshSubmit.disabled = true;
  sshSubmit.textContent = "Connecting…";
  try {
    const result = await window.tacosDesktop.connectSsh({ target: sshTarget.value, remotePort: sshPort.value });
    if (!result.ok) {
      sshError.textContent = result.error;
    } else {
      renderSshHistory(await window.tacosDesktop.getSshHistory());
    }
  } catch {
    sshError.textContent = "Something went wrong while connecting.";
  }
  sshSubmit.disabled = false;
  sshSubmit.textContent = "Connect over SSH";
});

sshClearHistory.addEventListener("click", async () => {
  try {
    renderSshHistory(await window.tacosDesktop.clearSshHistory());
    sshError.textContent = "";
  } catch {
    sshError.textContent = "Could not clear SSH history.";
  }
});

sshKeyButton.addEventListener("click", async () => {
  const result = await window.tacosDesktop.getSshPublicKey();
  if (!result.ok) {
    sshError.textContent = result.error;
    return;
  }
  sshKeyText.hidden = false;
  sshKeyText.value = result.publicKey;
  sshKeyText.select();
});

const localChoice = document.getElementById("local-choice");
const joinChoice = document.getElementById("join-choice");
const sshChoice = document.getElementById("ssh-choice");
const localError = document.getElementById("local-error");

function chooseMode(mode) {
  localError.textContent = "";
  form.hidden = mode !== "join";
  sshForm.hidden = mode !== "ssh";
  joinChoice.hidden = mode !== "ssh";
  sshChoice.hidden = mode === "ssh";
  if (mode === "join") { input.focus(); input.select(); }
  if (mode === "ssh") sshTarget.focus();
}

joinChoice.addEventListener("click", () => chooseMode("join"));
sshChoice.addEventListener("click", () => chooseMode("ssh"));
localChoice.addEventListener("click", async () => {
  chooseMode(null);
  localChoice.disabled = joinChoice.disabled = sshChoice.disabled = true;
  localChoice.textContent = "Starting…";
  try {
    const result = await window.tacosDesktop.useLocalServer();
    if (result.ok) return;
    localError.textContent = result.error;
  } catch {
    localError.textContent = "Could not start local TaCos. Try again.";
  }
  localChoice.disabled = joinChoice.disabled = sshChoice.disabled = false;
  localChoice.textContent = "Use locally";
});

async function initChoices() {
  try {
    localChoice.hidden = !await window.tacosDesktop.hasLocalServer();
  } catch {
    localChoice.hidden = true;
  }
  if (sshForm.hidden) chooseMode("join");
}

void initSsh();
void init();
void initChoices();
