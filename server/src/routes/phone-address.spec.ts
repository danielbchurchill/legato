import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import type { Database } from "../sqlite.js";
import { openDb } from "../db.js";
import { installAuthGate } from "../auth/gate.js";
import { createOwnerForTest } from "../auth/test-app.js";
import { createSession } from "../auth/sessions.js";
import type { LanInterface } from "../network/interfaces.js";
import { authRoutes } from "./auth.js";
import { phoneAddressRoutes, type PhoneAddressDeps } from "./phone-address.js";

// Issue #548. Which addresses, and in what order, is network/interfaces.ts's
// and its spec's; this is the route around it: who may ask, the URL's port,
// and that it reads the interfaces each time it's asked.

const lan = (name: string, address: string): LanInterface => ({
  name,
  address,
  ipv4: [address],
  subnets: [`${address}/24`],
  addresses: [address],
});
const LOOPBACK: LanInterface = {
  name: "lo0",
  address: "127.0.0.1",
  ipv4: ["127.0.0.1"],
  subnets: ["127.0.0.1/8"],
  addresses: [],
  loopback: true,
};

let db: Database;
let app: FastifyInstance;
let token: string;
let interfaces: LanInterface[];
let reads: number;

async function buildApp(deps: PhoneAddressDeps): Promise<FastifyInstance> {
  const instance = Fastify();
  await instance.register(cookie);
  installAuthGate(instance, db);
  await instance.register(authRoutes(db), { prefix: "/api/v1" });
  await instance.register(phoneAddressRoutes(deps), { prefix: "/api/v1" });
  await instance.ready();
  return instance;
}

function get(headers: Record<string, string> = { authorization: `Bearer ${token}` }, query = "") {
  return app.inject({ method: "GET", url: `/api/v1/phone-address${query}`, headers });
}

beforeEach(async () => {
  db = openDb(":memory:");
  interfaces = [LOOPBACK, lan("en0", "192.168.1.20")];
  reads = 0;
  app = await buildApp({
    interfaces: () => {
      reads += 1;
      return interfaces;
    },
    route: async () => null,
    port: () => 8903,
  });
  token = (await createOwnerForTest(app)).token;
});

afterEach(async () => {
  await app.close();
});

describe("GET /phone-address — who may ask", () => {
  it("is behind the sign-in gate", async () => {
    expect((await get({})).statusCode).toBe(401);
  });

  it("refuses a signed-in user who isn't the owner", async () => {
    const legacy = db
      .prepare(`INSERT INTO users (provider, provider_user_id, role) VALUES ('github', '42', 'legacy') RETURNING id`)
      .get() as { id: number };
    const session = createSession(db, legacy.id);
    const res = await get({ authorization: `Bearer ${session.token}` });
    expect(res.statusCode).toBe(403);
    expect(res.json().reason).toBe("owner_only");
  });

  // A media ticket is the owner's too, but it rides in <img> URLs.
  it("refuses the owner's media ticket", async () => {
    const session = createSession(db, 1);
    const res = await get({}, `?t=${session.mediaTicket}`);
    expect(res.statusCode).toBe(403);
  });
});

describe("GET /phone-address — the answer", () => {
  it("answers the URL a phone opens, on the port the server listens on", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual({ urls: ["http://192.168.1.20:8903"] });
  });

  it("answers every home-network address, best first, and none it can't use", async () => {
    interfaces = [
      LOOPBACK,
      lan("utun4", "100.101.102.103"),
      lan("en0", "192.168.1.20"),
      lan("bridge100", "192.168.64.1"),
      lan("en7", "192.168.1.21"),
    ];
    expect((await get()).json()).toEqual({ urls: ["http://192.168.1.20:8903", "http://192.168.1.21:8903"] });
  });

  it("answers an empty list with no network, never a loopback address", async () => {
    interfaces = [LOOPBACK];
    expect((await get()).json()).toEqual({ urls: [] });
  });

  it("reads the interfaces again each time it's asked, so a new network shows", async () => {
    interfaces = [LOOPBACK];
    expect((await get()).json().urls).toEqual([]);
    interfaces = [LOOPBACK, lan("en0", "192.168.1.20")];
    expect((await get()).json().urls).toEqual(["http://192.168.1.20:8903"]);
    expect(reads).toBe(2);
  });
});

describe("GET /phone-address — the port", () => {
  it("is the one the socket is bound to", async () => {
    await app.close();
    // The same database, so the owner's session still holds.
    app = await buildApp({ interfaces: () => [lan("en0", "192.168.1.20")], route: async () => null });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const bound = app.server.address();
    if (bound === null || typeof bound !== "object") throw new Error("not listening");
    expect((await get()).json().urls).toEqual([`http://192.168.1.20:${bound.port}`]);
  });
});
