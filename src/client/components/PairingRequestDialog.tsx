/* The dialog for a device that wants to pair (see server/devices.ts): the number that the device shows too, what the
   device says it is, and Allow and Deny. Shown in every browser that has the access token, until one of them answers
   or the request expires. Closing it denies */

import { useRef } from "react";
import type { PairingRequest } from "../../shared/devices.ts";
import { answerPairingRequest, usePairingRequests } from "../pairing.ts";
import { Dialog } from "./Dialog.tsx";

export function PairingRequestDialog() {
  const [request] = usePairingRequests();
  //keyed by the request: the next one shows afresh
  return request ? <RequestDialog key={request.id} request={request} /> : null;
}

function RequestDialog({ request }: { request: PairingRequest }) {
  const allowed = useRef(false);
  return (
    <Dialog title="Allow this device?" okLabel="Allow" cancelLabel="Deny"
      onSubmit={async () => {
        allowed.current = true;
        await answerPairingRequest(request, true);
      }}
      onClose={() => {
        if (!allowed.current)
          void answerPairingRequest(request, false).catch(() => { });
      }}>
      <div className="pairing-request">
        <div>A device wants to connect to Hooivork: <b>{request.name}</b>{request.address ? <> from {request.address}</> : null}.</div>
        <div className="pairing-request__number">{request.number}</div>
        <div>Allow it only when the device shows this same number.</div>
        <div className="hint">It gets full access to Hooivork, which is a shell as you on this computer.</div>
      </div>
    </Dialog>
  );
}
