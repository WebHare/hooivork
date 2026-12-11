/* Web pages that Claude shows in the chat with show_page (server/pagetool.ts, client/chat/PageFrame.tsx). See "Web
   pages in the chat" in doc/conversations.md */

/** What the chat needs to show a page: a field of its chat item (role "page") */
export interface PageInfo {
  /** The address, checked with checkPageUrl */
  url: string;
  /** Its origin, shown in the title bar so it's clear which site this really is */
  origin: string;
  title: string;
  /** The height to start with, in CSS pixels, if none is remembered */
  height: number;
  /** False for a single-use link: never loaded again by itself, and no reload */
  reloadable: boolean;
}

export const minPageHeight = 150;
export const defaultPageHeight = 500;
/** The limits of the height Claude asks for. The user can drag it to anything from minPageHeight up */
export const pageHeightRange = [200, 1500] as const;
export const maxPageTitle = 200;
export const maxPageUrl = 8192;

const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);

function isLoopback(hostname: string) {
  return loopbackHosts.has(hostname) || hostname.endsWith(".localhost");
}

/** Check an address for show_page and return it normalized. `ownHosts` are the Host headers Hooivork answers to
    (eg. "127.0.0.1:7775"), lower case: a page of Hooivork itself is never shown. Throws with what is wrong */
export function checkPageUrl(input: string, ownHosts: Iterable<string> = []): URL {
  if (input.length > maxPageUrl)
    throw new Error("The address is too long");
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Not a valid address (it needs https://)");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname)))
    throw new Error("Only https: addresses can be shown, and http: only for localhost");
  if (url.username || url.password)
    throw new Error("The address may not contain a user name or password");
  const own = new Set([...ownHosts].map(host => host.toLowerCase()));
  if (own.has(url.host.toLowerCase()) || own.has(`${url.hostname}:${url.port || (url.protocol === "https:" ? "443" : "80")}`.toLowerCase()))
    throw new Error("Hooivork can't show its own pages");
  return url;
}

/** The height Claude asked for, within pageHeightRange, or the default */
export function clampPageHeight(height: unknown): number {
  if (typeof height !== "number" || !Number.isFinite(height))
    return defaultPageHeight;
  return Math.round(Math.min(pageHeightRange[1], Math.max(pageHeightRange[0], height)));
}

/** The PageInfo of a show_page call's input (from the transcript, so anything can be in there), or null if it can't
    be shown */
export function getPageInfo(input: unknown, ownHosts: Iterable<string> = []): PageInfo | null {
  const { url, title, height, reloadable } = (input ?? {}) as Record<string, unknown>;
  if (typeof url !== "string")
    return null;
  try {
    const checked = checkPageUrl(url, ownHosts);
    return {
      url: checked.href,
      origin: checked.origin,
      title: (typeof title === "string" && title.trim() ? title.trim() : checked.host).slice(0, maxPageTitle),
      height: clampPageHeight(height),
      reloadable: reloadable !== false
    };
  } catch {
    return null;
  }
}
