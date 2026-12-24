/* The devices that want to pair with Hooivork (see server/devices.ts): pushed by the backend, to the browsers that
   have the access token only. A paired device never gets them, and may not ask for them */

import { useSyncExternalStore } from "react";
import type { PairingRequest } from "../shared/devices.ts";
import { api } from "./api.ts";
import { socket } from "./socket.ts";

let current: PairingRequest[] = [];
const listeners = new Set<() => void>();

function set(requests: PairingRequest[]) {
  current = requests;
  for (const listener of [...listeners])
    listener();
}

function fetch() {
  //Refused on a paired device
  api.getPairingRequests().then(set, () => { });
}

socket.subscribe(msg => {
  if (msg.type === "pairing.requests")
    set(msg.requests);
});
socket.onConnection(connected => {
  if (connected)
    fetch();
});
if (socket.connected)
  fetch();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The devices that wait for Allow or Deny, the first one first */
export function usePairingRequests(): PairingRequest[] {
  return useSyncExternalStore(subscribe, () => current);
}

/** Allow or deny a device. It is gone from the list right away, in every browser once the backend says so */
export async function answerPairingRequest(request: PairingRequest, allow: boolean) {
  set(current.filter(r => r.id !== request.id));
  await api.answerPairingRequest({ id: request.id, allow });
}
