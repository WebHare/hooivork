/* Paired devices: other devices (eg. a phone) that got access to Hooivork by pairing, each with a session of its own
   instead of the access token. See server/devices.ts and "Paired devices" in doc/architecture.md */

/** A paired device, as the UI shows it */
export interface PairedDevice {
  id: string;
  /** What it said it is when it paired, eg. "iPhone (Safari)" */
  name: string;
  /** When it was paired, and when it last did a request (ISO) */
  created: string;
  lastSeen: string;
  /** The address its last request came from */
  lastAddress: string;
}

/** A pairing code was made: what the QR code carries, and until when it can be used (ISO) */
export interface PairingStart {
  code: string;
  expires: string;
}

/** A device used the pairing code and waits for Allow or Deny on this computer */
export interface PairingRequest {
  id: string;
  /** The three digits that the device shows too */
  number: string;
  /** What the device says it is, and the address it connects from */
  name: string;
  address: string;
  /** Until when it can be answered (ISO) */
  expires: string;
}

/** Where a device opens the pairing page. The code goes behind it as the fragment, which a browser doesn't send */
export const pairingPath = "/pair";
