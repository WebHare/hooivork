/* Whether this browser runs on the computer that Hooivork runs on: it reached the backend on a loopback address.
   Not so on another device (eg. a paired phone, see "Remote access" in doc/settings.md), which gets no offers that
   only do something on that computer's screen, such as opening a program */

export function isLocalHost(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost") || /^127(\.\d+){3}$/.test(hostname) || hostname === "[::1]" || hostname === "::1";
}

export const onThisComputer = isLocalHost(location.hostname);
