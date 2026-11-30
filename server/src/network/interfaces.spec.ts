import { describe, expect, it } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import { isHomeInterface, lanInterfaces, localAddressToward, type LanInterface } from "./interfaces.js";

// Made-up addresses throughout, in the ranges a home router hands out.

function entry(cidr: string, more: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo {
  const address = cidr.split("/")[0]!;
  const family = address.includes(":") ? "IPv6" : "IPv4";
  return { address, netmask: "", family, internal: false, mac: "", cidr, scopeid: 0, ...more } as NetworkInterfaceInfo;
}

const lan = (name: string, cidr: string, ...more: string[]): LanInterface => {
  const address = cidr.split("/")[0]!;
  return { name, address, ipv4: [address], subnets: [cidr], addresses: [address, ...more] };
};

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

describe("localAddressToward", () => {
  it("answers from the routing table without sending anything", async () => {
    expect(await localAddressToward("127.0.0.1")).toBe("127.0.0.1");
  });
});
