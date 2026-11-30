import { createSocket } from "node:dgram";
import { BlockList } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { isTailnetAddress } from "../auth/clientAddress.js";

/* This machine's network interfaces, told apart the one way for everything
 * that needs to know which network is which:
 *   - the mDNS responder answers on each one with its own addresses
 *     (discovery/advertise.ts, issue #326);
 *   - the away-from-home check counts only the home network's subnets as
 *     home (tailscale/where.ts, issue #412);
 *   - the desktop app shows the address a phone on the home network opens
 *     (homeNetworkAddresses below, routes/phone-address.ts, issue #548).
 * All of it is os.networkInterfaces(), read when asked, so it's the same
 * TypeScript on macOS, Windows and Linux, and the specs pass a table in. */

// An interface the responder answers on. It joins the mDNS group and sends
// from `address`, the first of its `ipv4` addresses, takes a client on one
// of its IPv4 `subnets` (CIDRs, as networkInterfaces() gives them) to be on
// its link, and has `addresses` of its own to advertise there. A client on
// wlan0 can reach wlan0's address, but not necessarily eth0's, and never
// tailscale0's 100.64.0.0/10 one unless it runs Tailscale itself. The
// `loopback` interface answers clients on this same machine, which can
// reach every address, so it has none of its own.
export type LanInterface = {
  name: string;
  address: string;
  ipv4: string[];
  subnets: string[];
  addresses: string[];
  loopback?: boolean;
};

// Every interface a client could ask on: each one with an IPv4 address,
// since the responder multicasts over IPv4, and loopback. Linux lists an
// alias label (eth0:1) under a name of its own, but it's the same link as
// eth0, so its addresses go with eth0's. Elsewhere a colon is just part of
// a name: Windows can have adapters called "VPN: Work" and "VPN: Home".
// IPv6 link-local addresses aren't advertised: a URL can't use one without
// its interface's scope id.
export function lanInterfaces(
  table: ReturnType<typeof networkInterfaces> = networkInterfaces(),
  platform: NodeJS.Platform = process.platform,
): LanInterface[] {
  const devices = new Map<string, NetworkInterfaceInfo[]>();
  for (const [name, entries] of Object.entries(table)) {
    const device = platform === "linux" ? name.replace(/:.*$/, "") : name;
    devices.set(device, [...(devices.get(device) ?? []), ...(entries ?? [])]);
  }
  const out: LanInterface[] = [];
  for (const [name, entries] of devices) {
    const ipv4 = entries.filter((e) => e.family === "IPv4");
    if (ipv4.length === 0) continue;
    const own = { name, address: ipv4[0]!.address, ipv4: ipv4.map((e) => e.address) };
    // A netmask that isn't one (no cidr) still leaves the address itself.
    const subnets = ipv4.map((e) => e.cidr ?? `${e.address}/32`);
    if (ipv4.some((e) => e.internal)) {
      if (!out.some((i) => i.loopback)) out.push({ ...own, subnets, addresses: [], loopback: true });
      continue;
    }
    const usable = entries.filter((e) => !e.internal && !(e.family === "IPv6" && /^fe80:/i.test(e.address)));
    out.push({ ...own, subnets, addresses: usable.map((e) => e.address) });
  }
  return out;
}

// Interfaces whose networks aren't the home network: Tailscale's own
// (tailscale0 on Linux, utun on a Mac, "Tailscale" on Windows), and the
// bridges Docker, libvirt and the like make for their guests. A Mac's
// vmnet bridges (bridge100 and up: UTM, Lima, Colima, Apple's
// Virtualization framework) are those too, and so on Windows are Hyper-V's
// own switches for WSL, Docker Desktop and its Default Switch, and the
// host-only adapters VirtualBox and VMware add. A Hyper-V switch someone
// made onto the LAN themselves has a name of their own, so it stays in:
// with one, the computer's own LAN address is on it. (Linux's veth pairs
// are "veth" and hex; "vEthernet" isn't one.)
const NOT_HOME_INTERFACE =
  /^(tailscale|utun|docker|br-|veth(?!ernet)|virbr|vmnet|vboxnet|cni|flannel|podman|lxcbr|lxdbr|bridge1\d\d|vEthernet \((WSL|Default Switch|DockerNAT)|VirtualBox Host-Only|VMware Network Adapter)/i;

/** Whether an interface, by its name, can be on the home network at all. */
export function isHomeInterface(name: string): boolean {
  return !NOT_HOME_INTERFACE.test(name);
}

// The address this machine reaches `destination` from: the routing table's
// answer, with nothing sent. Connecting a UDP socket only asks the table.
// Null when there's no route (no network) or the system won't say.
export function localAddressToward(destination: string, port = 9): Promise<string | null> {
  return new Promise((resolve) => {
    const probe = createSocket("udp4");
    let settled = false;
    const done = (address: string | null) => {
      if (settled) return;
      settled = true;
      probe.close();
      resolve(address);
    };
    const local = () => {
      try {
        return probe.address().address;
      } catch {
        return null;
      }
    };
    probe.on("error", () => done(null));
    try {
      probe.connect(port, destination, () => done(local()));
    } catch {
      done(null);
    }
  });
}

// Issue #548: the addresses a phone on the home network opens Legato at.
//
// Only IPv4: the server listens on 0.0.0.0 (index.ts), so an IPv6 address
// wouldn't answer, and a machine with only IPv6 has none to offer. Never
// loopback, a Tailscale address (a phone without Tailscale can't reach it,
// and one with Tailscale is better off with the ts.net name), a container
// or VM bridge, or a link-local 169.254 address (what a computer gives
// itself when nothing on the network answered). The home network's private
// addresses (RFC 1918) come first, and of those, the one this machine's
// default route leaves from, since that's the network it's really on. Any
// other address an interface has (a public one, on a network that hands
// those out) comes after them.
const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");

const NEVER = new BlockList();
NEVER.addSubnet("0.0.0.0", 8, "ipv4");
NEVER.addSubnet("127.0.0.0", 8, "ipv4");
NEVER.addSubnet("169.254.0.0", 16, "ipv4");
NEVER.addSubnet("224.0.0.0", 3, "ipv4");

export function homeNetworkAddresses(interfaces: LanInterface[], defaultRoute: string | null = null): string[] {
  const candidates = interfaces
    .filter((i) => !i.loopback && isHomeInterface(i.name))
    .flatMap((i) => i.ipv4)
    .filter((address) => !NEVER.check(address, "ipv4") && !isTailnetAddress(address));
  const rank = (address: string) => (PRIVATE.check(address, "ipv4") ? 0 : 2) + (address === defaultRoute ? 0 : 1);
  // Sorting is stable, so each rank keeps the order the system lists them in.
  return [...new Set(candidates)].sort((a, b) => rank(a) - rank(b));
}

// An address in TEST-NET-1 (RFC 5737), which nobody uses: the route to it
// is the default route, so the address this machine would reach it from
// is the one its default route leaves by. Nothing is sent to it.
const OUTSIDE = "192.0.2.1";

export type HomeNetworkDeps = {
  interfaces?: () => LanInterface[];
  route?: (destination: string) => Promise<string | null>;
};

/** This machine's addresses on the home network, best first, read now. */
export async function readHomeNetworkAddresses(deps: HomeNetworkDeps = {}): Promise<string[]> {
  const interfaces = (deps.interfaces ?? (() => lanInterfaces()))();
  const defaultRoute = await (deps.route ?? localAddressToward)(OUTSIDE);
  return homeNetworkAddresses(interfaces, defaultRoute);
}
