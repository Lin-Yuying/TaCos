const { contextBridge, ipcRenderer } = require("electron");

// Tag the document once React has hydrated so desktop-only chrome applies
// without causing a hydration attribute mismatch.
window.addEventListener("load", () => {
  setTimeout(() => {
    const root = document.documentElement;
    root.dataset.desktop = "true";
    // When React takes <html> over again it clears the attribute, and the window's buttons
    // would then sit on top of the page.
    new MutationObserver(() => {
      if (root.dataset.desktop !== "true") root.dataset.desktop = "true";
    }).observe(root, { attributes: true, attributeFilter: ["data-desktop"] });
  }, 0);
});

contextBridge.exposeInMainWorld("tacosDesktop", {
  hasLocalServer: () => ipcRenderer.invoke("tacos:has-local-server"),
  useLocalServer: () => ipcRenderer.invoke("tacos:use-local-server"),
  getServerUrl: () => ipcRenderer.invoke("tacos:get-server-url"),
  getServerHistory: () => ipcRenderer.invoke("tacos:get-server-history"),
  connect: (url) => ipcRenderer.invoke("tacos:connect", url),
  connectSsh: (config) => ipcRenderer.invoke("tacos:connect-ssh", config),
  getSshConfig: () => ipcRenderer.invoke("tacos:get-ssh-config"),
  getSshHistory: () => ipcRenderer.invoke("tacos:get-ssh-history"),
  clearSshHistory: () => ipcRenderer.invoke("tacos:clear-ssh-history"),
  getSshPublicKey: () => ipcRenderer.invoke("tacos:ssh-public-key"),
  retry: () => ipcRenderer.invoke("tacos:retry"),
  changeServer: () => ipcRenderer.invoke("tacos:change-server"),
  openLogs: () => ipcRenderer.invoke("tacos:open-logs"),
  clipboard: {
    writeText: (text) => ipcRenderer.invoke("tacos:clipboard:write-text", text),
    readText: () => ipcRenderer.invoke("tacos:clipboard:read-text"),
    paste: () => ipcRenderer.invoke("tacos:edit:paste"),
    pastePlain: () => ipcRenderer.invoke("tacos:edit:paste-plain"),
  },
  // Agent on this computer, for a TaCos server. Keys go in and only their last 4 characters come out.
  runner: {
    status: () => ipcRenderer.invoke("tacos:runner:status"),
    ensure: (input) => ipcRenderer.invoke("tacos:runner:ensure", input),
    stop: () => ipcRenderer.invoke("tacos:runner:stop"),
    keys: {
      list: () => ipcRenderer.invoke("tacos:runner:keys", "listKeys"),
      save: (input) => ipcRenderer.invoke("tacos:runner:keys", "saveKey", input),
      remove: (id) => ipcRenderer.invoke("tacos:runner:keys", "removeKey", id),
      setEditModel: (id, model) => ipcRenderer.invoke("tacos:runner:keys", "setEditModel", id, model),
      test: (id) => ipcRenderer.invoke("tacos:runner:keys", "testKey", id),
      models: (id) => ipcRenderer.invoke("tacos:runner:keys", "listModels", id),
      discoverModels: (input) => ipcRenderer.invoke("tacos:runner:keys", "discoverModels", input),
      testModel: (input) => ipcRenderer.invoke("tacos:runner:keys", "testModel", input),
      findImports: () => ipcRenderer.invoke("tacos:runner:keys", "findImports"),
      importKeys: (refs) => ipcRenderer.invoke("tacos:runner:keys", "importKeys", refs),
    },
  },
  // Markdown files handed over by Finder/Explorer. The page pulls the queue when it has
  // a workspace to import into, and re-pulls whenever the main process says one arrived.
  takeOpenFiles: () => ipcRenderer.invoke("tacos:take-open-files"),
  onOpenFiles: (handler) => {
    const listener = () => handler();
    ipcRenderer.on("tacos:open-files-queued", listener);
    return () => ipcRenderer.removeListener("tacos:open-files-queued", listener);
  },
  // H-DESKTOP-UPDATE-01: desktop app binary update (not Settings › Harness CLI update).
  appUpdate: {
    getStatus: () => ipcRenderer.invoke("tacos:app-update:status"),
    check: () => ipcRenderer.invoke("tacos:app-update:check"),
    download: () => ipcRenderer.invoke("tacos:app-update:download"),
    install: () => ipcRenderer.invoke("tacos:app-update:install"),
    restart: () => ipcRenderer.invoke("tacos:app-update:restart"),
    cancel: () => ipcRenderer.invoke("tacos:app-update:cancel"),
    onStatus: (handler) => {
      const listener = (_event, status) => handler(status);
      ipcRenderer.on("tacos:app-update:status-changed", listener);
      return () => ipcRenderer.removeListener("tacos:app-update:status-changed", listener);
    },
  },
});
