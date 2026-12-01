import type { Advertiser } from "./advertise.js";

// Issue #315: advertising can be turned on and off while the server runs.
// The desktop app spawns its server with LEGATO_MDNS from Settings → serving
// (src-tauri/src/server_process.rs), and when someone flips that switch it
// says so down the server's stdin (stdinLifeline.ts's readStdinCommands)
// rather than restarting the server, which would cut off a phone that's
// playing from it.
//
// Nothing advertises before the port is open, so a switch turned on while
// the server is still starting waits for start(). Each change waits for the
// one before it: an advertiser that's stopping has sent its goodbye before
// the next one announces the same name.

export type MdnsSwitch = {
  /** Whether it should be advertising, whatever it's doing this moment. */
  readonly on: boolean;
  /** Turns advertising on or off. Before start() it only records which. */
  set(on: boolean): void;
  /** The port is open: advertise with `begin` whenever the switch is on. */
  start(begin: () => Advertiser): void;
  /** Stops advertising, with the goodbye that takes it off clients' lists. */
  stop(): Promise<void>;
};

export function mdnsSwitch(initial: boolean, log: (message: string) => void = () => {}): MdnsSwitch {
  let want = initial;
  let begin: (() => Advertiser) | null = null;
  let advertiser: Advertiser | null = null;
  let settled: Promise<void> = Promise.resolve();

  const apply = () => {
    settled = settled.then(async () => {
      if (want && begin && !advertiser) {
        advertiser = begin();
      } else if (!want && advertiser) {
        const stopping = advertiser;
        advertiser = null;
        await stopping.stop();
      }
    });
    settled = settled.catch((err) => log(`mDNS: ${err instanceof Error ? err.message : String(err)}`));
    return settled;
  };

  return {
    get on() {
      return want;
    },
    set(on) {
      if (on === want) return;
      want = on;
      log(on ? "mDNS: advertising turned on" : "mDNS: advertising turned off");
      void apply();
    },
    start(next) {
      begin = next;
      void apply();
    },
    stop() {
      want = false;
      return apply();
    },
  };
}
