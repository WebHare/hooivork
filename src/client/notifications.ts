/* Desktop notifications (see doc/notifications.md). The backend sends a notify message to every browser when a
   conversation wants attention; this browser shows it if the user turned notifications on here and isn't
   looking at Hooivork. Whether they're on is remembered per browser, as the browser's permission is per browser too */

import type { NotifyMessage } from "../shared/protocol.ts";
import { socket } from "./socket.ts";
import { electron } from "./electron.ts";

const storageKey = "hooivork.notifications";

export type NotificationSupport = NotificationPermission | "unsupported";

/** Whether this browser can show notifications, and whether the user allowed them for Hooivork */
export function getNotificationSupport(): NotificationSupport {
  //Browsers only offer notifications to secure pages: https, or http on localhost/127.0.0.1
  return "Notification" in window && window.isSecureContext ? Notification.permission : "unsupported";
}

/** The user turned notifications on in this browser (and may have revoked the permission since) */
export function isNotificationsOn() {
  try {
    return localStorage.getItem(storageKey) === "on";
  } catch {
    return false;
  }
}

export function setNotificationsOn(on: boolean) {
  try {
    localStorage.setItem(storageKey, on ? "on" : "off");
  } catch {
    //not remembered, eg. in a private window. Nothing better to do
  }
}

/** Offer notifications once, when the user sends their first message: the moment they start waiting for Claude, and
    a click or key press, which browsers require for the permission request. Only if the user never chose in Settings
    (nothing stored yet): what the browser answers is stored, so it isn't asked again. Where the permission is granted
    already (eg. in the Electron app), they're simply turned on. Call it synchronously from the click or key handler */
export function offerNotificationsOnce() {
  try {
    if (localStorage.getItem(storageKey) !== null)
      return;
  } catch {
    return;
  }
  const support = getNotificationSupport();
  if (support === "granted")
    setNotificationsOn(true);
  else if (support === "default")
    void Notification.requestPermission().then(permission => setNotificationsOn(permission === "granted"), () => {});
  else
    setNotificationsOn(false); //denied or unsupported: nothing to offer, and no reason to try again
}

/** Ask the browser for permission. Must be called from a click (or similar), or browsers ignore it */
export async function requestNotificationPermission(): Promise<NotificationSupport> {
  if (getNotificationSupport() === "default")
    await Notification.requestPermission();
  return getNotificationSupport();
}

/** The user isn't looking at Hooivork: its tab is hidden, or its window doesn't have the focus */
function isAway() {
  return document.visibilityState !== "visible" || !document.hasFocus();
}

/** The tag makes a newer notification for the same conversation replace the older one, also across browser tabs.
    renotify makes the replacement alert you again: without it, browsers silently replace a notification that is still
    in the system's notification center. (TypeScript's DOM types don't know renotify yet) */
function notificationOptions(body: string, tag: string): NotificationOptions {
  return { body, tag, renotify: true } as NotificationOptions;
}

/** Show a notification right away, to try out whether notifications reach you. Resolves with what happened, as
    far as the browser tells: whether it handed the notification to the system, or why not */
export function showTestNotification(): Promise<string> {
  const browser = electron ? "The app" : "The browser";
  return new Promise(resolve => {
    let notification: Notification;
    try {
      notification = new Notification("Hooivork", notificationOptions("Notifications work. You'll get them while you aren't looking at Hooivork.", "hooivork-test"));
    } catch (e) {
      resolve(`${browser} refused to show it: ${(e as Error).message}`);
      return;
    }
    const timer = setTimeout(() => resolve(`${browser} didn't report whether it showed the notification.`), 5000);
    notification.onshow = () => {
      clearTimeout(timer);
      resolve(`${browser} passed it on to the system. If you didn't see it, the system hides it: on macOS, check System Settings > Notifications for ${electron ? "Hooivork" : "this browser"}, and whether a Focus (Do Not Disturb) is on.`);
    };
    notification.onerror = () => {
      clearTimeout(timer);
      resolve(electron
        ? "The app couldn't show it. Check whether notifications are allowed for Hooivork in the system's settings."
        : "The browser couldn't show it. Check whether notifications are allowed for this site and for the browser itself.");
    };
  });
}

/** The notification shown per conversation (one at a time: a newer one replaces it, as they share a tag) */
const shown = new Map<string, Notification>();

function show(msg: NotifyMessage, onOpen: (workspaceId: string, convId: string) => void) {
  let notification: Notification;
  try {
    notification = new Notification(msg.title, notificationOptions(msg.body, `hooivork-${msg.convId}`));
  } catch {
    return; //eg. browsers that only allow notifications from a service worker
  }
  shown.set(msg.convId, notification);
  notification.onclick = () => {
    window.focus();
    notification.close();
    onOpen(msg.workspaceId, msg.convId);
  };
  notification.onclose = () => {
    if (shown.get(msg.convId) === notification)
      shown.delete(msg.convId);
  };
}

/** Show the backend's notify messages while the user is away. `onOpen` selects the conversation when the user clicks
    a notification. Returns the function to stop */
export function listenForNotifications(onOpen: (workspaceId: string, convId: string) => void) {
  return socket.subscribe(msg => {
    if (msg.type === "notify" && isNotificationsOn() && getNotificationSupport() === "granted" && isAway())
      show(msg, onOpen);
  });
}

/** The user looks at this conversation now: its notification is old news */
export function closeNotification(convId: string) {
  shown.get(convId)?.close();
}
