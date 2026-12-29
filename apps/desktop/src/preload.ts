import { contextBridge, ipcRenderer } from "electron";

// Fetch the per-launch dashboard token from the main process synchronously
// before page scripts run, and keep it in this window's sessionStorage only.
const desktopToken = ipcRenderer.sendSync("get-desktop-token") as string | undefined;
if (desktopToken) {
  try {
    window.sessionStorage.setItem("cowork_dashboard_token", desktopToken);
  } catch {
    // Storage may be unavailable before the page origin is ready; retry on load.
  }
  window.addEventListener("DOMContentLoaded", () => {
    try {
      window.sessionStorage.setItem("cowork_dashboard_token", desktopToken);
    } catch {
      // Ignore storage failures.
    }
  }, { once: true });
}

contextBridge.exposeInMainWorld("cowork", {
  getProjectRoot: () => ipcRenderer.invoke("get-project-root"),
  openExternal: (url: string) => ipcRenderer.invoke("open-external", url),
  openPath: (p: string) => ipcRenderer.invoke("open-path", p),
  platform: process.platform,
});
