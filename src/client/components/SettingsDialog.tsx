/* The global settings (see shared/settings.ts and doc/settings.md) */

import { useEffect, useRef, useState } from "react";
import type { Settings } from "../../shared/settings.ts";
import { getNotificationSupport, type NotificationSupport, isNotificationsOn, requestNotificationPermission, setNotificationsOn, showTestNotification } from "../notifications.ts";
import { saveSettings, useSettings } from "../settings.ts";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const sendKeyOptions: Array<{ value: Settings["sendKey"]; label: string }> = [
  { value: "mod-enter", label: `${isMac ? "⌘Enter" : "Ctrl+Enter"} sends, Enter starts a new line` },
  { value: "enter", label: "Enter sends, Shift+Enter starts a new line" }
];

const notificationHints: Record<NotificationSupport, string> = {
  granted: "This setting is kept in this browser, not for every browser.",
  default: "Your browser will ask whether Hooivork may show notifications. This setting is kept in this browser.",
  denied: "Your browser blocks notifications from Hooivork. Allow them in the browser's settings for this site, then open Settings again.",
  unsupported: "This browser can't show notifications for this page. Browsers only allow them for https pages or pages on localhost."
};

/** The pages of the dialog, in the order of its sidebar */
const pages = [
  { key: "general", title: "General", render: () => <GeneralSettings /> }
] as const;

type PageKey = typeof pages[number]["key"];

/** The settings dialog, like macOS Settings: a sidebar with pages on the left, and every change applies right away
    (there is no OK or Cancel) */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<PageKey>("general");

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const current = pages.find(p => p.key === page) ?? pages[0];

  return (
    <dialog ref={dialog} className="dialog settings" onCancel={onClose} aria-label="Settings">
      <nav className="settings__sidebar" aria-label="Settings pages">
        {pages.map(p => (
          <button key={p.key} type="button" className={`settings__page${p.key === page ? " settings__page--current" : ""}`}
            aria-current={p.key === page ? "page" : undefined} onClick={() => setPage(p.key)}>
            {p.title}
          </button>
        ))}
      </nav>
      <div className="settings__main">
        <div className="settings__header">
          <h2>{current.title}</h2>
          <button type="button" className="settings__close" aria-label="Close" title="Close" onClick={onClose}>✕</button>
        </div>
        <div className="settings__content">{current.render()}</div>
      </div>
    </dialog>
  );
}

/** Settings that apply everywhere. Each change is saved right away */
function GeneralSettings() {
  const settings = useSettings();
  const [support, setSupport] = useState(getNotificationSupport);
  const [notify, setNotify] = useState(() => isNotificationsOn() && support === "granted");
  const [testResult, setTestResult] = useState("");
  const [error, setError] = useState("");

  async function toggleNotify(on: boolean) {
    //Ask for permission right away: browsers only allow that in response to a click
    const newSupport = on ? await requestNotificationPermission() : support;
    setSupport(newSupport);
    const enabled = on && newSupport === "granted";
    setNotify(enabled);
    setNotificationsOn(enabled);
  }

  function changeSendKey(sendKey: Settings["sendKey"]) {
    setError("");
    saveSettings({ sendKey }).catch((e: Error) => setError(e.message));
  }

  return <>
    <fieldset className="field">
      <legend className="field__label">Sending a message</legend>
      {sendKeyOptions.map(o => (
        <label key={o.value} className="radio">
          <input type="radio" name="sendkey" checked={settings.sendKey === o.value} onChange={() => changeSendKey(o.value)} />
          {o.label}
        </label>
      ))}
    </fieldset>
    <fieldset className="field">
      <legend className="field__label">Notifications</legend>
      <label className="checkbox">
        <input type="checkbox" checked={notify} disabled={support === "unsupported" || support === "denied"} onChange={e => void toggleNotify(e.target.checked)} />
        Show a desktop notification when Claude needs you or is done, or a command finishes, while you aren't looking at Hooivork
      </label>
      <div className="hint">{notificationHints[support]}</div>
      {support === "granted" && <div><button type="button" onClick={() => {
        setTestResult("Sending…");
        void showTestNotification().then(setTestResult);
      }}>Send a test notification</button></div>}
      {testResult && <div className="hint">{testResult}</div>}
    </fieldset>
    {error && <div className="error">{error}</div>}
  </>;
}

/** How to send a message, for the message box's placeholder */
export function describeSendKey(sendKey: Settings["sendKey"]) {
  return sendKey === "enter" ? "Enter to send" : `${isMac ? "⌘Enter" : "Ctrl+Enter"} to send`;
}

/** Whether this key press in a message box sends the message */
export function isSendKey(sendKey: Settings["sendKey"], e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; nativeEvent: KeyboardEvent }) {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) //Enter also confirms a word in an input method (eg. Japanese)
    return false;
  if (sendKey === "enter")
    return !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
  return e.metaKey || e.ctrlKey;
}
