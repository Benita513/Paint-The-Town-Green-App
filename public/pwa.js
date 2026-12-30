// Loaded on every page: turns on offline use and the "Install app" button.
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("Offline use is off:", err));

const installButton = document.getElementById("installBtn");
const installed =
  matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isApple =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let installPrompt = null;

// Android and desktop Chrome or Edge offer an install window.
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  if (installButton) installButton.hidden = false;
});
window.addEventListener("appinstalled", () => {
  if (installButton) installButton.hidden = true;
});
// iPhones have no install window, so the button explains the steps instead.
if (installButton && isApple && !installed) installButton.hidden = false;

installButton?.addEventListener("click", async () => {
  if (!installPrompt) {
    document.getElementById("installHelp").showModal();
    return;
  }
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  installButton.hidden = true;
});
