import { describe, expect, it } from "bun:test";
import type { Advertiser } from "./advertise.js";
import { mdnsSwitch } from "./mdnsSwitch.js";

// Issue #315: the desktop app's Settings turn its server's advertising on
// and off while the server runs.

type Fake = Advertiser & { stopped: boolean; release: () => void };

function fakes() {
  const made: Fake[] = [];
  // Each stop waits until the test lets it finish, as a responder waits on
  // its goodbye going out.
  const begin = () => {
    let release = () => {};
    const done = new Promise<void>((resolve) => (release = resolve));
    const fake: Fake = {
      backend: "responder",
      stopped: false,
      release: () => release(),
      stop: async () => {
        fake.stopped = true;
        await done;
      },
    };
    made.push(fake);
    return fake;
  };
  return { made, begin };
}

const settle = () => Bun.sleep(5);

describe("mdnsSwitch", () => {
  it("advertises from start() when it starts on", async () => {
    const { made, begin } = fakes();
    const mdns = mdnsSwitch(true);
    await settle();
    expect(made).toHaveLength(0);
    mdns.start(begin);
    await settle();
    expect(made).toHaveLength(1);
  });

  it("doesn't advertise when it starts off, until it's switched on", async () => {
    const { made, begin } = fakes();
    const mdns = mdnsSwitch(false);
    mdns.start(begin);
    await settle();
    expect(made).toHaveLength(0);
    mdns.set(true);
    await settle();
    expect(made).toHaveLength(1);
    expect(mdns.on).toBe(true);
  });

  it("waits for the port when it's switched on during startup", async () => {
    const { made, begin } = fakes();
    const mdns = mdnsSwitch(false);
    mdns.set(true);
    await settle();
    expect(made).toHaveLength(0);
    mdns.start(begin);
    await settle();
    expect(made).toHaveLength(1);
  });

  it("stops with the goodbye when switched off, and only once", async () => {
    const { made, begin } = fakes();
    const mdns = mdnsSwitch(true);
    mdns.start(begin);
    await settle();
    mdns.set(false);
    mdns.set(false);
    await settle();
    expect(made[0].stopped).toBe(true);
    made[0].release();
    await settle();
    expect(made).toHaveLength(1);
  });

  it("announces again only once the last goodbye has gone", async () => {
    const { made, begin } = fakes();
    const mdns = mdnsSwitch(true);
    mdns.start(begin);
    await settle();
    mdns.set(false);
    await settle();
    expect(made[0].stopped).toBe(true);
    mdns.set(true);
    await settle();
    expect(made).toHaveLength(1);
    made[0].release();
    await settle();
    expect(made).toHaveLength(2);
    expect(made[1].stopped).toBe(false);
  });

  it("leaves an advertiser running through an off and on in one go", async () => {
    const { made, begin } = fakes();
    const mdns = mdnsSwitch(true);
    mdns.start(begin);
    await settle();
    mdns.set(false);
    mdns.set(true);
    await settle();
    expect(made).toHaveLength(1);
    expect(made[0].stopped).toBe(false);
  });

  it("stop() ends advertising for good, as the server exits", async () => {
    const { made, begin } = fakes();
    const mdns = mdnsSwitch(true);
    mdns.start(begin);
    await settle();
    const stopped = mdns.stop();
    made[0].release();
    await stopped;
    expect(made[0].stopped).toBe(true);
    expect(mdns.on).toBe(false);
  });

  it("stop() on a switch that never advertised resolves at once", async () => {
    const mdns = mdnsSwitch(false);
    mdns.start(() => {
      throw new Error("advertised while off");
    });
    await mdns.stop();
  });

  it("logs a failed start rather than throwing, and can be switched on again", async () => {
    const lines: string[] = [];
    const { made, begin } = fakes();
    let fail = true;
    const mdns = mdnsSwitch(false, (line) => lines.push(line));
    mdns.start(() => {
      if (fail) throw new Error("no interfaces");
      return begin();
    });
    mdns.set(true);
    await settle();
    expect(lines.some((line) => line.includes("no interfaces"))).toBe(true);
    fail = false;
    mdns.set(false);
    mdns.set(true);
    await settle();
    expect(made).toHaveLength(1);
  });
});
