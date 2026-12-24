/* The Remote access page of the settings (see "Remote access" in doc/settings.md): the addresses Hooivork listens on
   (the `listeners` setting) and the devices paired through them (see server/devices.ts). A device is added by scanning
   a QR code that carries a pairing code */

import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { pairingPath, type PairedDevice, type PairingStart } from "../../shared/devices.ts";
import { getListenerError, getListenerHostHeader, normalizeListenerHost, type Listener, type NetworkAddress } from "../../shared/settings.ts";
import { api } from "../api.ts";
import { askConfirm } from "../confirm.ts";
import { formatAge } from "../conversations.ts";
import { useCanPair, usePairingRequests } from "../pairing.ts";
import { saveSettings, useSettings } from "../settings.ts";
import { socket } from "../socket.ts";

type ListenerInfo = Awaited<ReturnType<typeof api.getListeners>>;

/** Whether a listener's host is only reachable from this machine */
function isLoopback(host: string) {
  return host === "localhost" || host === "::1" || /^127\./.test(host);
}

/** A QR code as an SVG. Always black on white, with the quiet zone around it: that is what scanners expect */
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    let d = "";
    for (let row = 0; row < count; row++)
      for (let col = 0; col < count; col++)
        if (qr.isDark(row, col))
          d += `M${col} ${row}h1v1h-1z`;
    return { size: count, path: d };
  }, [text]);
  return (
    <svg className="remote-access__qr" role="img" aria-label={label} viewBox={`-4 -4 ${size + 8} ${size + 8}`} shapeRendering="crispEdges">
      <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** The paired devices, kept up to date. null until they are known */
function useDevices(): PairedDevice[] | null {
  const [devices, setDevices] = useState<PairedDevice[] | null>(null);
  useEffect(() => {
    let alive = true;
    const fetch = () => api.listDevices().then(result => alive && setDevices(result), () => { });
    fetch();
    const unsubscribe = socket.subscribe(msg => {
      if (msg.type === "devices")
        fetch();
    });
    const unsubscribeConnection = socket.onConnection(connected => {
      if (connected)
        fetch();
    });
    return () => {
      alive = false;
      unsubscribe();
      unsubscribeConnection();
    };
  }, []);
  return devices;
}

/** Shows the QR code for pairing a device through one of `addresses` (Host headers, eg. "100.64.1.2:7775"). The
    pairing code works once and for a short time: after that, New code makes another. The code stops working when this
    is closed */
function AddDevice({ addresses, onClose }: { addresses: string[]; onClose: () => void }) {
  const [address, setAddress] = useState(addresses[0]);
  const [pairing, setPairing] = useState<PairingStart | null>(null);
  /** Why there is no QR code (anymore): "" while there is one */
  const [ended, setEnded] = useState<"" | "used" | "expired">("");
  const [error, setError] = useState("");
  const requests = usePairingRequests();
  const host = addresses.includes(address) ? address : addresses[0];

  function start() {
    setError("");
    setEnded("");
    setPairing(null);
    api.startPairing().then(setPairing, (e: Error) => setError(e.message));
  }

  useEffect(() => {
    start();
    return () => void api.cancelPairing().catch(() => { });
  }, []);

  useEffect(() => {
    if (!pairing || ended)
      return;
    const timer = setTimeout(() => setEnded("expired"), Math.max(0, Date.parse(pairing.expires) - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing, ended]);

  //A device handed the code in: it shows its number now, and the dialog with Allow and Deny is open
  useEffect(() => {
    if (requests.length)
      setEnded("used");
  }, [requests.length]);

  const url = pairing && `http://${host}${pairingPath}#${pairing.code}`;
  return (
    <div className="remote-access__add">
      {addresses.length > 1 && <label className="remote-access__address">
        Through
        <select value={host} onChange={e => setAddress(e.target.value)}>
          {addresses.map(a => <option key={a} value={a}>http://{a}/</option>)}
        </select>
      </label>}
      {error
        ? <div className="error">{error}</div>
        : ended === "used"
          ? <div>{requests.length ? "The device shows a number. Compare it with the one in the dialog, then allow or deny it." : "That code was used. Make a new one to pair another device, or to try again."}</div>
          : ended === "expired"
            ? <div>The code has expired.</div>
            : url
              ? <>
                <QrCode text={url} label="QR code to pair a device" />
                <div className="hint">Scan this with the device's camera, on a network that reaches <code>http://{host}/</code>. The device then shows a number that Hooivork shows here too. The code works once, for 2 minutes.</div>
              </>
              : <div className="hint">Making a code…</div>}
      <div className="remote-access__buttons">
        {(error || ended) && !requests.length && <button type="button" onClick={start}>New code</button>}
        <button type="button" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}

/** The paired devices, with Add device and taking their access away */
function Devices({ devices, addresses }: { devices: PairedDevice[] | null; addresses: string[] }) {
  const canPair = useCanPair();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const known = useRef<Set<string> | null>(null);

  //A device was paired: the QR code has done its work
  useEffect(() => {
    if (!devices)
      return;
    if (known.current && devices.some(d => !known.current!.has(d.id)))
      setAdding(false);
    known.current = new Set(devices.map(d => d.id));
    setNow(Date.now());
  }, [devices]);

  async function revoke(device?: PairedDevice) {
    if (!await askConfirm(device ? `Take away the access of '${device.name}'? It is disconnected right away, and has to be paired again.` : "Take away the access of every paired device? They are disconnected right away.", device ? "Revoke" : "Revoke all"))
      return;
    setError("");
    try {
      await api.revokeDevice(device ? { id: device.id } : {});
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="field">
      <div className="field__label">Paired devices</div>
      {devices?.length
        ? <table className="listeners">
          <tbody>
            {devices.map(device => (
              <tr key={device.id}>
                <td>{device.name}</td>
                <td className="hint">Last seen {formatAge(device.lastSeen, now)}{device.lastAddress ? ` from ${device.lastAddress}` : ""}</td>
                <td><button type="button" onClick={() => void revoke(device)}>Revoke</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        : <div className="hint">{devices ? "No device is paired." : "…"}</div>}
      {adding
        ? <AddDevice addresses={addresses} onClose={() => setAdding(false)} />
        : <div className="remote-access__buttons">
          <button type="button" disabled={!canPair || !addresses.length} onClick={() => setAdding(true)}>Add device…</button>
          {(devices?.length ?? 0) > 1 && <button type="button" onClick={() => void revoke()}>Revoke all</button>}
        </div>}
      {!canPair
        ? <div className="hint">Devices can only be added on the computer that Hooivork runs on.</div>
        : !addresses.length && <div className="hint">Add an address that the device can reach first, below.</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

type KeepAwakeStatus = Awaited<ReturnType<typeof api.getKeepAwake>>;

/** The `keepAwake` setting, with whether the computer is being kept awake now. `deviceCount`: it only is while
    devices are paired */
function KeepAwakeSetting({ deviceCount }: { deviceCount: number }) {
  const settings = useSettings();
  const [status, setStatus] = useState<KeepAwakeStatus | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    //The backend applies a change just after it tells us about it
    const timer = setTimeout(() => void api.getKeepAwake().then(result => alive && setStatus(result), () => { }), 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [settings.keepAwake, deviceCount]);

  return (
    <div className="field">
      <label className="checkbox">
        <input type="checkbox" checked={settings.keepAwake} disabled={status?.supported === false}
          onChange={e => void saveSettings({ keepAwake: e.target.checked }).then(() => setError(""), (err: Error) => setError(err.message))} />
        Keep this computer awake while devices are paired
      </label>
      <div className="hint">
        {status?.supported === false
          ? "Not available on this system."
          : status?.error
            ? `That failed: ${status.error}`
            : <>A device can't wake this computer up, so it must not fall asleep by itself. The display may still sleep, and closing a laptop's lid still puts it to sleep.{status?.active ? " It is being kept awake now." : settings.keepAwake && !deviceCount ? " Not now: no device is paired." : ""}</>}
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

/** The addresses Hooivork listens on next to the one of config.yml (the `listeners` setting), and the devices paired
    through them. A change applies right away */
export function RemoteAccessSettings() {
  const settings = useSettings();
  const devices = useDevices();
  const [info, setInfo] = useState<ListenerInfo | null>(null);
  const [network, setNetwork] = useState<NetworkAddress[]>([]);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stored = JSON.stringify(settings.listeners);

  //Fetch the states again when the listeners change, also in another browser
  useEffect(() => {
    api.getListeners().then(setInfo, (e: Error) => setError(e.message));
    api.getNetworkAddresses().then(setNetwork, () => { });
  }, [stored]);

  async function save(listeners: Listener[]) {
    setBusy(true);
    setError("");
    try {
      await saveSettings({ listeners });
      setInfo(await api.getListeners());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function isListening(listener: Listener) {
    const key = getListenerHostHeader(listener);
    return settings.listeners.some(l => getListenerHostHeader(l) === key) || Boolean(info?.main && getListenerHostHeader(info.main) === key);
  }

  async function add(listener: Listener) {
    const problem = getListenerError(listener);
    if (problem)
      return setError(problem);
    if (isListening(listener))
      return setError(`Hooivork already listens on ${getListenerHostHeader(listener)}`);
    if (await save([...settings.listeners, listener])) {
      setHost("");
      setPort("");
    }
  }

  async function retry() {
    setBusy(true);
    setError("");
    try {
      const listeners = await api.retryListeners();
      setInfo(current => current && { ...current, listeners });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const statuses = new Map(info?.listeners.map(l => [getListenerHostHeader(l), l]));
  const anyFailed = info?.listeners.some(l => l.state === "failed");
  //Where a device can pair: what listens and isn't only reachable from this machine
  const reachable = [
    ...(info?.main && !isLoopback(info.main.host) ? [info.main] : []),
    ...settings.listeners.filter(l => !isLoopback(l.host) && statuses.get(getListenerHostHeader(l))?.state === "listening")
  ].map(getListenerHostHeader);
  //This machine's addresses that Hooivork doesn't listen on yet, on the port of the main address
  const suggestions = info?.main ? network.map(n => ({ ...n, listener: { host: n.address, port: info.main!.port } })).filter(n => !isListening(n.listener)) : [];

  return <>
    <div className="hint">Use Hooivork from another device, eg. your phone: let Hooivork listen on an address that the device can reach, such as this computer's address on a VPN, and pair the device by scanning a QR code. A change applies right away; removing an address cuts off the browsers connected through it.</div>
    <div className="listeners-warning">Whoever can reach an address and gets paired (or has the access token) gets a shell as you. The connection isn't encrypted (plain http), unless the network itself is, as a VPN is. Only add addresses on networks you trust.</div>
    <Devices devices={devices} addresses={reachable} />
    <KeepAwakeSetting deviceCount={devices?.length ?? 0} />
    <div className="field">
      <div className="field__label">Addresses</div>
      <table className="listeners">
        <tbody>
          {info?.main && <tr>
            <td><code>http://{getListenerHostHeader(info.main)}/</code></td>
            <td className="hint">From config.yml</td>
            <td />
          </tr>}
          {settings.listeners.map(listener => {
            const key = getListenerHostHeader(listener);
            const status = statuses.get(key);
            return (
              <tr key={key}>
                <td><code>http://{key}/</code></td>
                <td className={status?.state === "failed" ? "error" : "hint"}>
                  {!status ? "…" : status.state === "failed" ? `Failed: ${status.error}` : isLoopback(listener.host) ? "Listening" : "Listening (reachable from the network)"}
                </td>
                <td><button type="button" disabled={busy} onClick={() => void save(settings.listeners.filter(l => l !== listener))}>Remove</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {anyFailed && <div><button type="button" disabled={busy} onClick={() => void retry()}>Try again</button></div>}
    </div>
    <form className="field" onSubmit={e => {
      e.preventDefault();
      void add({ host: normalizeListenerHost(host), port: Number(port.trim() || NaN) });
    }}>
      <div className="field__label">Add an address</div>
      {suggestions.length > 0 && <table className="listeners">
        <tbody>
          {suggestions.map(s => (
            <tr key={`${s.interface} ${s.address}`}>
              <td><code>http://{getListenerHostHeader(s.listener)}/</code></td>
              <td className="hint">{s.vpn ? `This computer on a VPN (${s.interface})` : `This computer on the local network (${s.interface}): not encrypted`}</td>
              <td><button type="button" disabled={busy} onClick={() => void add(s.listener)}>Add</button></td>
            </tr>
          ))}
        </tbody>
      </table>}
      <div className="listeners__add">
        <input type="text" aria-label="Host name or IP address" placeholder="Host name or IP address" value={host} spellCheck={false} autoComplete="off"
          onChange={e => setHost(e.target.value)} />
        <input type="number" aria-label="Port" placeholder="Port" min={1} max={65535} step={1} value={port}
          onChange={e => setPort(e.target.value)} />
        <button type="submit" disabled={busy || !host.trim() || !port.trim()}>Add</button>
      </div>
      <div className="hint">A host name must be one of this machine's own (eg. its name on a VPN); listening on every address (0.0.0.0) isn't possible. With the access token you can also log in on an address without pairing: open the URL Hooivork printed at startup with that address instead.</div>
    </form>
    {error && <div className="error">{error}</div>}
  </>;
}
