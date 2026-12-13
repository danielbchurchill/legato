import path from "node:path";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import { openDb } from "./db.js";
import { PORT, DATA_DIR, MDNS_ENABLED, SERVER_NAME, STREAM_CACHE_BUDGET } from "./config.js";
import { FFMPEG_PATH, FPCALC_PATH } from "./mediaBinaries.js";
import { installAuthGate, redactCredentials } from "./auth/gate.js";
import { clientAddress, installClientAddress } from "./auth/clientAddress.js";
import { registerRoutes } from "./routes/register.js";
import { setupCodes } from "./auth/setupCode.js";
import { ownerExists } from "./auth/owner.js";
import { installLegatoIdentity, legatoIdentity, LegatoIdentity } from "./auth/legatoIdentity.js";
import { advertise } from "./discovery/advertise.js";
import { mdnsSwitch } from "./discovery/mdnsSwitch.js";
import { installRelayTunnel, RelayTunnel } from "./tunnel/relayTunnel.js";
import { webClientRoutes } from "./routes/web-client.js";
import { watchLibraryRoot } from "./scan/watcher.js";
import { reconcileInterruptedScans } from "./scan/scanner.js";
import { backfillFuzzyIndex } from "./match/backfill-fuzzy-index.js";
import { mergeDuplicatePeople } from "./match/people.js";
import { attachUpgradedCovers, upgradeReleaseIdentities } from "./match/releaseUpgrade.js";
import { enqueueArtistCreditLookups } from "./enrich/artistCredit.js";
import { pruneBeyondMemberBoundIfDue } from "./enrich/members.js";
import { foldArtistNameVariantsIfDue } from "./match/artistFold.js";
import { refreshBridgeMembers } from "./entities/bridges.js";
import { recomputeOffThread } from "./recompute.js";
import { localEdgeRulesChanged } from "./match/localEdgesQueue.js";
import { runDueJobs } from "./enrich/worker.js";
import { GIT_SHA, VERSION } from "./version.js";
import { startUpdateChecks } from "./update/check.js";
import { trimStreamCacheOnStart } from "./stream/budget.js";
import { startCacheSweeps } from "./cover/sweepSchedule.js";
import { startOriginalYearsRead } from "./scan/originalYears.js";
import { CACHE_DIR } from "./stream/cache.js";
import { insightsComputed } from "./insights/recompute.js";
import { similarityComputed } from "./similarity/similarity.js";
import { loadServerKey } from "./auth/serverKey.js";
import { installPictures, Pictures } from "./account/pictures.js";
import { readStdinCommands, stopWhenStdinCloses } from "./stdinLifeline.js";

// Checked before anything else touches disk (openDb below creates the data
// dir and runs migrations) — `legato-server --version` should work without
// needing a real LEGATO_DATA_DIR, the same way `--help`/`--version` work on
// any other CLI tool. Plain `.includes()` rather than a real argv parser:
// this is the only flag the binary takes.
if (process.argv.includes("--version") || process.argv.includes("-v")) {
  console.log(`legato-server ${VERSION} (${GIT_SHA})`);
  process.exit(0);
}

// Fastify's default request serializer, except the URL: media tickets
// (issue #112, auth/gate.ts) ride in query strings, and every cover
// thumbnail would otherwise write a working credential into the log.
const app = Fastify({
  logger: {
    serializers: {
      req: (request) => ({
        method: request.method,
        url: redactCredentials(request.url),
        host: request.host,
        remoteAddress: clientAddress(request),
        remotePort: request.socket?.remotePort,
      }),
    },
  },
});
app.log.info(`legato-server ${VERSION} (${GIT_SHA})`);

// Issue #373: a desktop app's server stops when the app is gone, however it
// went (stdinLifeline.ts). The same path as a SIGTERM, so a server that
// advertises over mDNS still says goodbye.
stopWhenStdinCloses(() => {
  try {
    app.log.info("stdin closed: the desktop app that started this server is gone, so it's stopping");
  } finally {
    process.kill(process.pid, "SIGTERM");
  }
});

// Issue #315: whether this server advertises over mDNS, which the desktop
// app's Settings can change while it runs (discovery/mdnsSwitch.ts). It
// starts from LEGATO_MDNS and advertises once the port is open, below.
const mdns = mdnsSwitch(MDNS_ENABLED, (message) => app.log.info(message));
readStdinCommands(
  (command) => mdns.set(command.on),
  (line) => app.log.warn(`stdin: ignoring "${line}", which isn't a command this server knows`),
);

// The logger comes up before openDb() so the pre-migration backup line
// (issue #191) lands with the rest of startup, and so a backup that can't
// be written ends in one readable fatal line rather than a stack trace.
// openDb() has already refused to migrate by the time it throws.
let db: ReturnType<typeof openDb>;
try {
  db = openDb(undefined, { log: (message) => app.log.info(message) });
} catch (err) {
  app.log.fatal(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

// The #1 support question this app generates on itself: standalone runs
// (`npm --prefix server run dev` without LEGATO_DATA_DIR) silently open a
// second, empty database next to the real one Tauri points at — a "healthy"
// server reporting zero of everything. Logging the resolved path and count
// up front turns that into a one-line diagnosis instead of a debugging session.
{
  const dbPath = path.join(DATA_DIR, "legato.db");
  const { count: fileCount } = db.prepare("SELECT COUNT(*) AS count FROM files").get() as {
    count: number;
  };
  app.log.info(`database: ${dbPath} (${fileCount} files)`);
}

// Issue #112: until an owner exists, every route but /health refuses to
// answer, and anyone creating the owner from another machine (the Mac
// talking to the Pi, a browser on the LAN) has to send the setup code. #113
// shows it on the /setup page too, and replaces it every ten minutes; each
// new one is logged here as well, at warn level so it stands out among the
// startup lines in journalctl or docker logs, for whoever reads the log
// instead of opening the page. Both stop once an owner exists.
if (!ownerExists(db)) {
  setupCodes.onIssue(({ code }, replaced) => {
    if (ownerExists(db)) return;
    app.log.warn(
      replaced
        ? `Setup code ${replaced} expired — the new one is ${code}, valid for 10 minutes.`
        : `No owner account yet — setup code ${code}, valid for 10 minutes. Open http://<this server>:${PORT}/setup ` +
            "in a browser on your network, or create the owner in the Legato app; from another machine it asks for this code.",
    );
  });
  setupCodes.scheduleRefresh(() => !ownerExists(db));
  // The legato.fm half of plan 02's claim (issue #237) has no timer here on
  // purpose: the server asks legato.fm about these codes only while a
  // /setup page is open and checking in (auth/claim.ts).
}

// Issue #123: a scan_jobs row stuck at status='running' means the
// server died mid-scan — nothing is actually running it. Reconciled to
// 'paused' before anything else starts, so "pause survives a restart"
// holds even for a restart nobody asked for, and a client that comes back
// later sees a resumable job instead of one that looks alive forever.
{
  const reconciled = reconcileInterruptedScans(db);
  if (reconciled > 0) app.log.info(`scan: reconciled ${reconciled} interrupted run(s) to paused`);
}

// Issue #173 follow-up: migration 0028 adds normalized_title/normalized_artist
// as NULL for rows that already existed, and an unchanged file never reaches
// tryFuzzyMatch again to self-heal them (mtime/size short-circuits scanFile()
// in scanner.ts) — so an in-place upgrade would silently lose fuzzy matching
// for its whole pre-existing unmatched/fuzzy_pending pool. Since #102/#103
// the server ships as a compiled binary the Tauri shell spawns as a sidecar,
// with no npm or server/ directory on the end user's machine, so this can't
// be a manual CLI step; it has to happen here, on every start. Cheap once a
// library is caught up — the query only matches rows still missing their
// normalized columns, which is none of them after the first run.
{
  const fuzzyIndexed = backfillFuzzyIndex(db);
  if (fuzzyIndexed > 0) app.log.info(`match: backfilled fuzzy-match index columns for ${fuzzyIndexed} file(s)`);
}

// Issue #273: a library from before this has the same person as both an
// artist node and a credit node, and credit lines joined by "," or "&" that
// were never split. The merge is done here, at once. The split needs each
// file's ARTISTS tag read again and, for a matched recording, MusicBrainz's
// artist credit, so it's queued for the enrichment worker
// (enrich/artistCredit.ts). Both are no-ops on a library that's caught up.
// Issue #607: so is a line nothing has split yet, whose names MusicBrainz's
// artist search hasn't been asked about; the first start with #607 queues
// every such line in the library, with no step from anyone.
{
  const merged = mergeDuplicatePeople(db);
  if (merged > 0) app.log.info(`people: merged ${merged} credit node(s) into the artist of the same name`);
  const queued = enqueueArtistCreditLookups(db);
  if (queued > 0) app.log.info(`people: queued ${queued} recording(s) to split credit lines joined by "," or "&"`);
}

// Issue #466: artists whose names differ only by case, spaces or a leading
// "The" are one artist now, and the duplicates the old lookups made are
// folded together here, once, on the first start after migration 0048
// (match/artistFold.ts). After the people merge, so a credit node has
// already joined its artist. If a node it folded away had tracks, the
// survivor's counts and the layout are recomputed once the server listens.
const artistFold = foldArtistNameVariantsIfDue(db, (level, message) => app.log[level](message));

// Issue #269: the band-membership lookup used to crawl without limit, and a
// database from then holds what it found, 180,000 artists on the Pi. This
// removes everything past the bound (enrich/members.ts). After the merge
// above, so merged producers count as the library artists they are. Issue
// #321: reading the bound takes seconds on a large library, so a start only
// prunes when the bound has changed or may have shrunk since the last
// prune, and otherwise reads one row. A failed prune is logged, not fatal:
// the next start tries again, and a server carrying the old crawl still
// works. The one failure that does stop the start is foreign keys that
// won't come back on afterwards. The time is in the line because a start
// that prunes is held up while it runs.
pruneBeyondMemberBoundIfDue(db, (level, message) => app.log[level](message));

// Issue #466: bridge members, the artists with no tracks of their own who
// link two of the library's artists (entities/bridges.ts). A scan places
// them, and so does each band-membership lookup; this places the ones a
// database already holds edges for, so George Harrison is on the map the
// first time this build starts, without a scan. After the prune, so an edge
// it removed doesn't count. It writes nothing when nothing has changed.
try {
  const bridges = refreshBridgeMembers(db);
  if (bridges.added.length + bridges.removed.length > 0) {
    app.log.info(`artists: placed ${bridges.added.length} bridge member(s), removed ${bridges.removed.length}`);
  }
} catch (err) {
  app.log.error(`artists: couldn't place bridge members: ${err instanceof Error ? err.message : String(err)}`);
}

// Issue #465: an album is its title without a disc suffix, by the artist
// its folder's files agree on or a compilation in its folder, no longer the
// ALBUM tag string alone. A library is re-filed under that rule once, here,
// on the first start after migration 0045 or 0053 changed it
// (match/releaseUpgrade.ts): an album's parts merge into one node and a node
// two artists' albums shared splits. The albums table and the map catch up
// in the recompute after listen, shared with the artist fold's, and art for
// split albums is read in the background.
const releaseUpgrade = (() => {
  const started = performance.now();
  const upgraded = upgradeReleaseIdentities(db);
  if (!upgraded) return null;
  app.log.info(
    `albums: filed ${upgraded.albums} album(s) by title, album artist and folder in ` +
      `${Math.round(performance.now() - started)} ms: merged ${upgraded.merged} node(s) into their album, ` +
      `split ${upgraded.split} album(s) off a shared node, retitled ${upgraded.retitled}, ` +
      `took ${upgraded.discNumbers} file(s)' disc number from a suffix`,
  );
  if (upgraded.needCovers.length > 0) {
    void attachUpgradedCovers(db, upgraded.needCovers).then(({ read, queued, failed, firstError }) => {
      app.log.info(
        `albums: read art for ${read} of ${upgraded.needCovers.length} split album(s) from their files, ` +
          `queued ${queued} Cover Art Archive lookup(s)`,
      );
      if (failed > 0) app.log.warn(`albums: couldn't read art from ${failed} album(s)' files, first ${firstError}`);
    });
  }
  return { recomputeAfter: upgraded.merged + upgraded.split + upgraded.retitled + upgraded.discNumbers > 0 };
})();

// Same one-line-diagnosis reasoning as the database log above: if a
// packaged build silently falls back to PATH resolution instead of the
// bundled binaries it should be finding, this is where that shows up.
app.log.info(`ffmpeg: ${FFMPEG_PATH}, fpcalc: ${FPCALC_PATH}`);

// @fastify/cors's actual default methods list is just GET,HEAD,POST — PUT/
// PATCH/DELETE are silently preflight-rejected by the browser otherwise.
// Real bug hit live: PATCH /nodes/:id/position failed with a bare
// "TypeError: Failed to fetch" from the browser (the server-side route
// itself was always fine — curl bypasses preflight entirely, which is
// exactly why this needs testing in an actual browser, not just curl).
// credentials: true (paired with reflecting the request's own Origin,
// which `origin: true` already does — the two must go together, since
// Access-Control-Allow-Origin: * is invalid alongside credentialed
// requests) so the frontend's fetches can carry the auth/auth.ts session
// cookie cross-origin, e.g. Vite's dev origin talking to this server's own.
await app.register(cors, {
  origin: true,
  credentials: true,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
});
await app.register(cookie);
await app.register(websocket);

// Manual cover-art uploads arrive as raw image bytes. Fastify only knows how
// to parse JSON out of the box and 415s anything else, so image/* gets a
// passthrough parser that hands the route an untouched Buffer.
app.addContentTypeParser(
  /^image\/.*/,
  { parseAs: "buffer", bodyLimit: 20 * 1024 * 1024 },
  (_request, body, done) => done(null, body),
);

// Issue #112: the owner gate goes on before any route exists, so every
// route registered after it (registerRoutes below, and anything added
// straight to `app` later in this file) is behind it. auth/gate.ts has the
// rules. The client address comes first, so every hook and route sees a
// request through legato.fm's tunnel as the tunnel's (auth/clientAddress.ts).
installClientAddress(app);
installAuthGate(app, db);
await registerRoutes(app, db);

// Issue #114: legato.fm's signing keys. syncSchedule() starts the daily
// refresh only if an account is already linked; an unlinked server makes
// no contact with legato.fm at all (auth/legatoIdentity.ts).
{
  const identity = new LegatoIdentity(db, {
    log: (level, message) => (level === "warn" ? app.log.warn(message) : app.log.info(message)),
  });
  installLegatoIdentity(db, identity);
  identity.syncSchedule();
  app.log.info(
    identity.enabled
      ? `legato.fm: server id ${identity.serverId()}, trusting ${identity.origin}${identity.scheduled ? " (linked, refreshing keys daily)" : " (not linked, no contact)"}`
      : "legato.fm: sign-in turned off (LEGATO_ID_ORIGIN=off)",
  );
}

// Issue #470: users' pictures. A linked user's legato.fm picture that
// didn't land before the last stop is fetched now, never awaited, so a
// picture host that's slow can't hold up startup.
{
  const store = new Pictures(db, {
    log: (level, message) => (level === "warn" ? app.log.warn(message) : app.log.info(message)),
  });
  installPictures(db, store);
  void store.syncPending();
}

// #116's web client and its SPA fallback. Registered after the gate like
// everything else; auth/gate.ts lets plain GET/HEAD outside the API
// prefixes through, so the sign-in screen loads before anyone is signed in.
await app.register(webClientRoutes(undefined, { serverId: loadServerKey(db).serverId }));

// Resume watching every already-configured root across restarts — a root
// added in a previous session shouldn't need a manual re-scan to notice
// files that changed while the server was down. (A full catch-up scan of
// changes made while offline is still a manual POST /scan for now — the
// watcher only sees events that occur while it's running.)
for (const root of db
  .prepare("SELECT id, path FROM library_roots WHERE enabled = 1")
  .all() as { id: number; path: string }[]) {
  watchLibraryRoot(db, root.id, root.path);
}

// Persistent queue, not a fire-and-forget in-memory one: enrich_jobs rows
// survive a restart, and this poller just needs to notice them again — no
// separate "resume the queue" step required. mbClient.ts's own throttle
// keeps every tick's requests at ~1req/sec regardless of how many jobs
// are due.
const ENRICH_POLL_INTERVAL_MS = 5000;
setInterval(() => {
  void runDueJobs(db);
}, ENRICH_POLL_INTERVAL_MS);

// Issue #110: the daily "is there a newer release" check. Never awaited, so
// GitHub being slow or unreachable can't hold up startup.
startUpdateChecks(db, (message) => app.log.info(message));

// Issue #423: a LEGATO_STREAM_CACHE_MB the stream cache's budget can't use
// is ignored, and said so here, once (config.ts). The cache is trimmed to
// its budget after every new transcode (stream/cache.ts), but a server
// upgraded from before the budget, or restarted with a smaller one, may
// already hold more, so it's trimmed once here as well. Never awaited:
// listing the cache is a stat per file, and nothing else needs to wait for
// that.
if (STREAM_CACHE_BUDGET.warning) app.log.warn(STREAM_CACHE_BUDGET.warning);
void trimStreamCacheOnStart(CACHE_DIR, (message) => app.log.info(message)).catch((err) => app.log.warn(err));

// Issues #551 and #564: cached covers no cover_art row names any more, and
// waveforms no file's hash names, are removed a minute after the server
// starts and after each scan, off the request loop, with one log line for
// each cache when any go (cover/sweepSchedule.ts).
startCacheSweeps(db, (level, message) => app.log[level](message));

// #672: a library scanned before original years were kept (ID3v2.3's TORY,
// ORIGINALYEAR) has its files' original years read once, in the background
// a few seconds after the start, never beside a scan or a recompute, and
// then one recompute works out the albums' (scan/originalYears.ts). A
// library that's caught up reads its files table and logs nothing.
startOriginalYearsRead(db, (level, message) => app.log[level](message));

// #468: Insights reads who your artists are tied to from tables a recompute
// fills (insights/recompute.ts). A server upgraded to it has a library and
// empty tables until its next scan, so the first start after the upgrade
// runs one recompute, on its Worker as a scan's runs, and the panel says
// it's working until then. Never awaited. A start that finds them filled
// reads one row. A start whose artist fold (#466, below) recomputes anyway
// leaves it to that one: a second call would queue a whole second run.
// Issue #322: migration 0055 dropped the dense similarity vectors, and a
// recompute writes them again, sparse. The first start after it runs one,
// as Insights' does, unless a recompute is starting anyway: Insights' just
// below, or the artist fold's and album upgrade's after listen. A second
// call would queue a whole second run. A start that finds vectors reads one
// row.
//
// Issue #323: a recompute derives local edges only for the files whose
// inputs changed, and for every file once when the rules it derives them by
// change (match/localEdgesQueue.ts). A build whose rules differ from the
// ones the library was last derived by, the first start after #323
// included, runs one recompute after listen, unless one of these is
// starting anyway.
let recomputeStarting = false;
const localEdgesOwed = localEdgeRulesChanged(db) && db.prepare("SELECT 1 FROM files LIMIT 1").get() != null;
if (
  !similarityComputed(db) &&
  insightsComputed(db) &&
  !artistFold?.recomputeAfter &&
  !releaseUpgrade?.recomputeAfter &&
  db.prepare("SELECT 1 FROM files LIMIT 1").get() != null
) {
  app.log.info("similarity: storing the similarity vectors sparsely, once, since this is the first start with them");
  recomputeStarting = true;
  void recomputeOffThread(db).then(
    () => app.log.info("similarity: ready"),
    (err) => app.log.warn(`similarity: the recompute failed, and the next scan tries again: ${err instanceof Error ? err.message : String(err)}`),
  );
}

if (!insightsComputed(db) && db.prepare("SELECT 1 FROM files LIMIT 1").get() != null) {
  if (artistFold?.recomputeAfter) {
    app.log.info("insights: the recompute after the artist fold works out how the library connects");
  } else {
    app.log.info("insights: working out how the library connects, once, since this is the first start with Insights");
    recomputeStarting = true;
    void recomputeOffThread(db).then(
      () => app.log.info("insights: ready"),
      (err) => app.log.warn(`insights: the recompute failed, and the next scan tries again: ${err instanceof Error ? err.message : String(err)}`),
    );
  }
}

app.listen({ port: PORT, host: "0.0.0.0" }, (err, address) => {
  if (err) {
    app.log.error(err);
    process.exit(1);
  }
  app.log.info(`legato-server listening at ${address}`);

  // Issue #466: see the fold above. Off the request loop, like any recompute.
  // Issue #465: the album upgrade's recompute is this same one, so a start
  // that does both runs it once.
  if (artistFold?.recomputeAfter || releaseUpgrade?.recomputeAfter) {
    void recomputeOffThread(db).catch((error) =>
      app.log.error(
        `artists/albums: recompute after the upgrade failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  } else if (localEdgesOwed && !recomputeStarting) {
    // Issue #323: see localEdgesOwed above. On the Worker, through the one
    // recompute queue, so a scan started meanwhile waits for it rather than
    // running beside it.
    app.log.info("local edges: the rules they're derived by changed, so every file's are derived again, once");
    void recomputeOffThread(db).then(
      () => app.log.info("local edges: derived for every file"),
      (err) => app.log.warn(`local edges: the recompute failed, and the next one tries again: ${err instanceof Error ? err.message : String(err)}`),
    );
  }

  // Issue #310: the tunnel through legato.fm, only on a server linked to a
  // legato.fm account (tunnel/relayTunnel.ts). After listen, because it
  // replays what comes down it against this server's own port.
  {
    const tunnel = new RelayTunnel(db, {
      port: PORT,
      log: (level, message) => (level === "warn" ? app.log.warn(message) : app.log.info(message)),
    });
    installRelayTunnel(db, tunnel);
    tunnel.sync();
  }

  // Issue #117: `_legato._tcp` on the LAN, for the desktop app's "servers on
  // this network" (discovery/advertise.ts). After listen, so it never names
  // a port that isn't open yet. Stopping cleanly sends the goodbye that
  // takes this server off clients' lists at once, rather than when the
  // records expire.
  //
  // The goodbye needs a handler for the signal, which a server that has
  // never advertised doesn't install, so it still stops the way it always
  // has. The desktop app's own server starts off unless Settings → serving
  // says otherwise (#315), and may be switched on later.
  let goodbyeOnExit = false;
  mdns.start(() => {
    if (!goodbyeOnExit) {
      goodbyeOnExit = true;
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.once(signal, () => {
          void Promise.race([mdns.stop(), new Promise((resolve) => setTimeout(resolve, 500))]).finally(() => process.exit(0));
        });
      }
    }
    return advertise(
      { name: SERVER_NAME, serverId: legatoIdentity(db).serverId(), version: VERSION, port: PORT },
      (level, message) => (level === "warn" ? app.log.warn(message) : app.log.info(message)),
    );
  });
  if (!mdns.on) {
    // The desktop app's own server lands here by default, so "why isn't it
    // on the connect screen" has a one-line answer in the log.
    app.log.info("mDNS: not advertising (LEGATO_MDNS=off)");
  }
});
