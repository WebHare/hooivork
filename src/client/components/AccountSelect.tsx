/* Choosing a workspace's Claude account (see "Accounts" in doc/settings.md), with each account's folder, whether it is
   logged in, and its session and weekly usage. A customizable select (appearance: base-select, see app.css): in a
   browser without it, a plain select that shows the options' text */

import { useEffect, useState } from "react";
import { defaultAccountId, defaultAccountTitle } from "../../shared/settings.ts";
import { api, type AccountInfo } from "../api.ts";
import { useSettings } from "../settings.ts";
import { useAllUsage } from "../usage.ts";
import { AccountUsageSummary } from "./UsageMeter.tsx";

/** The accounts with their login status, from the backend (it asks Claude Code for each, which takes a moment). Null
    while loading. Only loaded while there are other accounts than the default one */
export function useAccountInfo(reloadKey: unknown = null): { accounts: AccountInfo[] | null; error: string; reload: () => void } {
  const settings = useSettings();
  const [accounts, setAccounts] = useState<AccountInfo[] | null>(null);
  const [error, setError] = useState("");
  const [loads, setLoads] = useState(0);
  const stored = JSON.stringify(settings.accounts);

  useEffect(() => {
    let stopped = false;
    api.listAccounts().then(list => {
      if (!stopped) {
        setAccounts(list);
        setError("");
      }
    }, (e: Error) => !stopped && setError(e.message));
    return () => {
      stopped = true;
    };
  }, [stored, loads, reloadKey]);

  return { accounts, error, reload: () => setLoads(n => n + 1) };
}

export function AccountSelect({ id, value, onChange }: { id?: string; value: string; onChange: (account: string) => void }) {
  const settings = useSettings();
  const usage = useAllUsage();
  const { accounts: infos } = useAccountInfo();
  const accounts = [{ id: defaultAccountId, title: defaultAccountTitle, configDir: "" }, ...settings.accounts];
  //An account that was removed meanwhile is still shown, so the select doesn't jump to another one
  if (!accounts.some(a => a.id === value))
    accounts.push({ id: value, title: "(removed account)", configDir: "" });

  /* The browser copies the selected option into <selectedcontent> when the selection changes, not when the option
     changes (its login is known, its usage fetched again): then the select is made anew */
  const selectedInfo = infos?.find(i => i.id === value);
  const selectedUsage = usage[value];
  const shown = JSON.stringify([selectedInfo?.path, selectedInfo?.status?.loggedIn, selectedInfo?.statusError, selectedUsage?.windows.map(w => [w.kind, Math.round(w.percent), w.severity])]);

  return (
    <select key={shown} id={id} className="accountselect" value={value} onChange={e => onChange(e.target.value)}>
      <button type="button"><selectedcontent /></button>
      {accounts.map(account => {
        const info = infos?.find(i => i.id === account.id);
        const loggedOut = info && !info.status?.loggedIn;
        return (
          <option key={account.id} value={account.id}>
            <span className="accountselect__title">{account.title}</span>
            {" "}<span className="accountselect__folder">{info?.path ?? account.configDir}</span>
            {" "}{loggedOut
              ? <span className="accountselect__problem">{info.statusError ? "Unknown login" : "Not logged in"}</span>
              : <AccountUsageSummary usage={usage[account.id] ?? null} />}
          </option>
        );
      })}
    </select>
  );
}
