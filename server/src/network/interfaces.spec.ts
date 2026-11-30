import { describe, expect, it } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import {
  homeNetworkAddresses,
  isHomeInterface,
  lanInterfaces,
  localAddressToward,
  readHomeNetworkAddresses,
  type LanInterface,
} from "./interfaces.js";

// Made-up addresses throughout, in the ranges a home router, Tailscale and
// Docker hand out.

function entry(cidr: string, more: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo {
  const address = cidr.split("/")[0]!;
  const family = address.includes(":") ? "IPv6" : "IPv4";
  return { address, netmask: "", family, internal: false, mac: "", cidr, scopeid: 0, ...more } as NetworkInterfaceInfo;
}

const lan = (name: string, cidr: string, ...more: string[]): LanInterface => {
  const address = cidr.split("/")[0]!;
  return { name, address, ipv4: [address], subnets: [cidr], addresses: [address, ...more] };
};

const LOOPBACK = [entry("127.0.0.1/8", { internal: true }), entry("::1/128", { internal: true })];

describe("lanInterfaces", () => {
  it("leaves out link-local addresses and an interface with no IPv4 address, and keeps an alias label with its interface on Linux", () => {
    const list = lanInterfaces(
      {
        lo0: [entry("127.0.0.1/8", { internal: true })],
        en0: [entry("192.168.1.20/24"), entry("fe80::1/64", { scopeid: 4 })],
        en1: [entry("fd00::5/64")],
        eth0: [entry("10.0.0.20/24"), entry("fd00::20/64")],
        "eth0:1": [entry("10.0.5.1/16")],
        // networkInterfaces() gives no cidr for a netmask that isn't one.
        eth1: [entry("172.16.0.9/32", { cidr: null })],
      },
      "linux",
    );
    expect(list).toEqual([
      { name: "lo0", address: "127.0.0.1", ipv4: ["127.0.0.1"], subnets: ["127.0.0.1/8"], addresses: [], loopback: true },
      lan("en0", "192.168.1.20/24"),
      {
        name: "eth0",
        address: "10.0.0.20",
        ipv4: ["10.0.0.20", "10.0.5.1"],
        subnets: ["10.0.0.20/24", "10.0.5.1/16"],
        addresses: ["10.0.0.20", "fd00::20", "10.0.5.1"],
      },
      lan("eth1", "172.16.0.9/32"),
    ]);
  });

  it("keeps a name with a colon whole everywhere but Linux", () => {
    const vpns = { "VPN: Work": [entry("10.8.0.2/24")], "VPN: Home": [entry("10.9.0.2/24")] };
    expect(lanInterfaces(vpns, "win32")).toEqual([lan("VPN: Work", "10.8.0.2/24"), lan("VPN: Home", "10.9.0.2/24")]);
  });
});

describe("isHomeInterface", () => {
  it("takes the names a LAN goes by on each system as home", () => {
    for (const name of ["en0", "en1", "eth0", "enp3s0", "wlan0", "wlp2s0", "br0", "bond0", "end0", "Wi-Fi", "Ethernet", "Ethernet 2"]) {
      expect(isHomeInterface(name)).toBe(true);
    }
  });

  it("leaves out Tailscale's, container and VM bridges, and Hyper-V's own switches", () => {
    for (const name of [
      "tailscale0",
      "Tailscale",
      "utun4",
      "docker0",
      "br-5f2c9a1b7d3e",
      "veth1a2b3c",
      "virbr0",
      "vmnet8",
      "vboxnet0",
      "cni0",
      "flannel.1",
      "podman0",
      "lxdbr0",
      "bridge100",
      "bridge101",
      "vEthernet (WSL)",
      "vEthernet (WSL (Hyper-V firewall))",
      "vEthernet (Default Switch)",
      "VirtualBox Host-Only Network",
      "VMware Network Adapter VMnet8",
    ]) {
      expect(isHomeInterface(name)).toBe(false);
    }
  });

  it("keeps a Mac's Thunderbolt bridge and a Hyper-V switch someone put on the LAN", () => {
    expect(isHomeInterface("bridge0")).toBe(true);
    expect(isHomeInterface("vEthernet (External)")).toBe(true);
  });
});

describe("homeNetworkAddresses", () => {
  const mac = (table: Parameters<typeof lanInterfaces>[0]) => lanInterfaces(table, "darwin");

  it("offers the one home-network address a computer has", () => {
    const interfaces = mac({
      lo0: LOOPBACK,
      en0: [entry("fe80::1c2b:3d4e:5f60:7182/64", { scopeid: 6 }), entry("192.168.1.20/24")],
    });
    expect(homeNetworkAddresses(interfaces)).toEqual(["192.168.1.20"]);
  });

  it("offers Wi-Fi and Ethernet both, the default route's first", () => {
    const interfaces = lanInterfaces(
      {
        lo: LOOPBACK,
        eth0: [entry("192.168.1.20/24")],
        wlan0: [entry("192.168.1.21/24")],
      },
      "linux",
    );
    expect(homeNetworkAddresses(interfaces)).toEqual(["192.168.1.20", "192.168.1.21"]);
    expect(homeNetworkAddresses(interfaces, "192.168.1.21")).toEqual(["192.168.1.21", "192.168.1.20"]);
  });

  it("never offers a Tailscale address, by its interface or by its range", () => {
    const interfaces = lanInterfaces(
      {
        "Loopback Pseudo-Interface 1": LOOPBACK,
        "Wi-Fi": [entry("192.168.1.20/24")],
        // On Windows, Tailscale's adapter carries the whole /10.
        Tailscale: [entry("100.101.102.103/10"), entry("fd7a:115c:a1e0::1234:5678/48")],
        // Tailscale's address on an interface with another name.
        "Some VPN": [entry("100.64.0.9/32")],
      },
      "win32",
    );
    expect(homeNetworkAddresses(interfaces)).toEqual(["192.168.1.20"]);
    // Even where the default route goes through Tailscale (an exit node).
    expect(homeNetworkAddresses(interfaces, "100.101.102.103")).toEqual(["192.168.1.20"]);
  });

  it("never offers a Docker bridge, a VM's or WSL's", () => {
    const linux = lanInterfaces(
      {
        lo: LOOPBACK,
        docker0: [entry("172.17.0.1/16")],
        "br-5f2c9a1b7d3e": [entry("172.18.0.1/16")],
        virbr0: [entry("192.168.122.1/24")],
        eth0: [entry("192.168.1.20/24")],
      },
      "linux",
    );
    expect(homeNetworkAddresses(linux)).toEqual(["192.168.1.20"]);
    const windows = lanInterfaces(
      {
        "vEthernet (WSL (Hyper-V firewall))": [entry("172.29.176.1/20")],
        Ethernet: [entry("10.0.0.20/24")],
        "Loopback Pseudo-Interface 1": LOOPBACK,
      },
      "win32",
    );
    expect(homeNetworkAddresses(windows)).toEqual(["10.0.0.20"]);
    const macOS = mac({ lo0: LOOPBACK, bridge100: [entry("192.168.64.1/24")], en0: [entry("192.168.1.20/24")] });
    expect(homeNetworkAddresses(macOS)).toEqual(["192.168.1.20"]);
  });

  it("offers nothing with no network: loopback and a self-assigned address don't count", () => {
    expect(homeNetworkAddresses(mac({ lo0: LOOPBACK }))).toEqual([]);
    expect(homeNetworkAddresses(mac({ lo0: LOOPBACK, en0: [entry("169.254.12.34/16")] }))).toEqual([]);
    expect(homeNetworkAddresses([])).toEqual([]);
  });

  it("offers nothing on an IPv6-only network, since the server only listens on IPv4", () => {
    const interfaces = mac({
      lo0: LOOPBACK,
      en0: [entry("fe80::1/64", { scopeid: 6 }), entry("2001:db8:1::20/64"), entry("fd12:3456:789a::20/64")],
    });
    expect(homeNetworkAddresses(interfaces)).toEqual([]);
  });

  it("puts private addresses before any other, and lists each once", () => {
    const interfaces = lanInterfaces(
      {
        lo: LOOPBACK,
        eth0: [entry("198.51.100.20/24")],
        eth1: [entry("192.168.1.20/24")],
        "eth1:0": [entry("192.168.1.20/24")],
      },
      "linux",
    );
    expect(homeNetworkAddresses(interfaces, "198.51.100.20")).toEqual(["192.168.1.20", "198.51.100.20"]);
  });
});

describe("readHomeNetworkAddresses", () => {
  it("reads the interfaces and the default route when asked", async () => {
    const asked: string[] = [];
    const addresses = await readHomeNetworkAddresses({
      interfaces: () => [lan("en0", "192.168.1.20/24"), lan("en7", "192.168.1.21/24")],
      route: async (destination) => {
        asked.push(destination);
        return "192.168.1.21";
      },
    });
    expect(addresses).toEqual(["192.168.1.21", "192.168.1.20"]);
    // A documentation address, never a real host: nothing is sent to it.
    expect(asked).toEqual(["192.0.2.1"]);
  });

  it("keeps the system's order when there's no default route", async () => {
    const addresses = await readHomeNetworkAddresses({
      interfaces: () => [lan("en0", "192.168.1.20/24"), lan("en7", "192.168.1.21/24")],
      route: async () => null,
    });
    expect(addresses).toEqual(["192.168.1.20", "192.168.1.21"]);
  });
});

describe("localAddressToward", () => {
  it("answers from the routing table without sending anything", async () => {
    expect(await localAddressToward("127.0.0.1")).toBe("127.0.0.1");
  });
});
