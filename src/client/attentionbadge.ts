/* Shows how many conversations wait for you (see listWorkspaces' `waiting`) in the browser tab: in its title, eg.
   "(3) Hooivork", and as a badge on the favicon. An installed app also gets the number on its dock or taskbar icon,
   where the browser supports that, and so does the Electron app. See doc/ui.md */

import type { HooivorkElectron } from "../shared/electron.ts";

const electron = (window as { hooivorkElectron?: HooivorkElectron }).hooivorkElectron;

const appName = "Hooivork";
const iconUrl = "/icon.svg";
/** The favicon is drawn at this size, large enough for high-resolution screens */
const size = 64;

let icon: Promise<HTMLImageElement | null> | null = null;

function loadIcon() {
  icon ??= new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = iconUrl;
  });
  return icon;
}

function getIconLink() {
  let link = document.querySelector<HTMLLinkElement>("link[rel=icon]");
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.append(link);
  }
  return link;
}

/** The icon with a red badge holding `count` in its top right corner */
async function drawBadgedIcon(count: number): Promise<string | null> {
  const img = await loadIcon();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!img || !ctx)
    return null;

  ctx.drawImage(img, 0, 0, size, size);
  const text = count > 9 ? "9+" : String(count);
  const radius = 17;
  const width = text.length > 1 ? 44 : radius * 2;
  const x = size - width, y = 0;
  ctx.fillStyle = "#e5322d";
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(x + 1.5, y + 1.5, width - 3, radius * 2 - 3, radius);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = `bold ${text.length > 1 ? 21 : 24}px -apple-system, system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + width / 2, y + radius + 1);
  return canvas.toDataURL("image/png");
}

let shown = -1;
/** Increased on every update, so a slow drawing for an older count doesn't overwrite a newer one */
let generation = 0;

/** Show `count` conversations waiting for you (0: none) */
export async function showWaitingCount(count: number) {
  if (count === shown)
    return;
  shown = count;
  const current = ++generation;

  document.title = count ? `(${count}) ${appName}` : appName;

  //The dock or taskbar badge: the Electron app's (through its preload), or that of an installed web app
  //(Chromium-based browsers; others don't have it)
  if (electron)
    electron.setBadgeCount(count);
  else if ("setAppBadge" in navigator)
    (count ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {});

  const href = count ? await drawBadgedIcon(count) : iconUrl;
  if (current === generation && href) {
    const link = getIconLink();
    link.type = href === iconUrl ? "image/svg+xml" : "image/png";
    link.href = href;
  }
}
