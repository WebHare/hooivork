/* Fetching something again whenever a pushed version number says it changed (the chat's items, see ChatPane.tsx).
   One fetch at a time: versions that come in while one runs are fetched when it's done. But a fetch that takes too
   long (its answer got lost, eg. on the way through the VS Code extension) doesn't hold up the later ones: after
   staleMs the next version starts a new fetch, and the late answer of the old one is ignored */

export interface VersionedFetcher {
  /** The latest version is `version`: fetch it, unless that's done or underway */
  want(version: number): void;
  /** Stop: no more fetches, results or errors */
  stop(): void;
}

export function createVersionedFetcher<T extends { version: number }>(options: {
  fetch: () => Promise<T>;
  onResult: (result: T) => void;
  onError: (error: Error) => void;
  /** After this many milliseconds a running fetch no longer holds up a new one */
  staleMs?: number;
  now?: () => number;
}): VersionedFetcher {
  const { fetch, onResult, onError, staleMs = 20_000, now = Date.now } = options;
  let stopped = false;
  let fetchedVersion = -1;
  let wantedVersion = -1;
  /** The number of the running fetch; a fetch that isn't the current one any more ignores its answer */
  let current = 0;
  /** When the running fetch started, 0 if none runs */
  let startedAt = 0;

  async function run() {
    const self = ++current;
    startedAt = now();
    try {
      while (!stopped && self === current && fetchedVersion < wantedVersion) {
        const result = await fetch();
        if (stopped || self !== current)
          return;
        fetchedVersion = result.version;
        onResult(result);
      }
    } catch (e) {
      if (!stopped && self === current)
        onError(e as Error);
    } finally {
      if (self === current)
        startedAt = 0;
    }
  }

  return {
    want(version) {
      wantedVersion = version;
      if (stopped || fetchedVersion >= wantedVersion)
        return;
      if (startedAt && now() - startedAt < staleMs)
        return; //the running fetch picks it up when it's done
      void run();
    },
    stop() {
      stopped = true;
    }
  };
}
