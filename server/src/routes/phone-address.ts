import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { bearerToken, SESSION_COOKIE } from "../auth/gate.js";
import { PORT } from "../config.js";
import { readHomeNetworkAddresses, type HomeNetworkDeps } from "../network/interfaces.js";

/* GET /phone-address (issue #548): the address a phone on the same home
 * network opens to play from this server, which the desktop app shows in
 * Settings → serving. Account says "on this computer" there, and the only
 * address the app itself knows is 127.0.0.1, the one a phone can't use.
 *
 *   { "urls": ["http://192.168.1.20:8899", …] }
 *
 * Best first (network/interfaces.ts says which and why). An empty list is
 * a real answer: this computer isn't on a network, and the app says so
 * rather than show a loopback address.
 *
 * The owner's alone, on a real session: an address on the home network is
 * nobody else's business, and a media ticket only reads media. It reads the
 * interfaces when asked, writes nothing, and never logs an address (the
 * request log has the URL, which has none in it). */

export type PhoneAddressDeps = HomeNetworkDeps & {
  // The port this server is listening on, so the spec needn't listen.
  port?: () => number;
};

function refuseUnlessOwner(request: FastifyRequest, reply: FastifyReply) {
  const viaSession = bearerToken(request) !== null || request.cookies[SESSION_COOKIE] !== undefined;
  if (request.authUser?.role === "owner" && viaSession) return null;
  reply.code(403);
  return { error: "Only this server's owner can see its address.", reason: "owner_only" };
}

export function phoneAddressRoutes(deps: PhoneAddressDeps = {}) {
  return async function routes(app: FastifyInstance) {
    // The port the socket really has, which is LEGATO_PORT's unless
    // something changed it; LEGATO_PORT's before it listens.
    const port =
      deps.port ??
      (() => {
        const bound = app.server.address();
        return bound !== null && typeof bound === "object" ? bound.port : PORT;
      });

    app.get("/phone-address", async (request, reply) => {
      const refused = refuseUnlessOwner(request, reply);
      if (refused) return refused;
      const addresses = await readHomeNetworkAddresses(deps);
      const listening = port();
      reply.header("cache-control", "no-store");
      return { urls: addresses.map((address) => `http://${address}:${listening}`) };
    });
  };
}
