/* Updates for the packaged app (see "Packaging" in doc/electron.md): electron-updater looks for a newer version in
   the GitHub releases of WebHare/hooivork (latest-mac.yml there, published by .github/workflows/app.yml), downloads it
   in the background and installs it when the app quits. A notification tells the user it is ready.

   Only for the packaged app: from the sources there's nothing to update (git pull is). Updating needs a signed app,
   and checks the signature of the update against it. */

import { autoUpdater } from "electron-updater";

/** How often it looks for a new version, besides at startup */
const checkInterval = 4 * 60 * 60 * 1000;

function check() {
  autoUpdater.checkForUpdatesAndNotify({
    title: "Hooivork {version} is ready",
    body: "It will be installed when you quit Hooivork."
  }).catch((e: unknown) => console.error(`Checking for updates failed: ${(e as Error).message}`));
}

export function startUpdates() {
  //Only our own line when a check fails (see check), not electron-updater's stack trace
  autoUpdater.logger = { info: () => {}, warn: console.warn, error: () => {}, debug: () => {} };
  check();
  setInterval(check, checkInterval).unref();
}
