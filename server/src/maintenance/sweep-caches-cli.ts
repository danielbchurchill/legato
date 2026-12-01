import { existsSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../config.js";
import { describeCoverSweep, sweepCoverCache } from "../cover/evict.js";
import { openDb } from "../db.js";
import { openSqlite, type Database } from "../sqlite.js";
import { sweepStreamCache } from "../stream/evict.js";
import { describeWaveformSweep, sweepWaveformCache } from "../waveform/evict.js";
import { formatBytes, type SweepReport } from "./evict.js";

// One-off entry point: `npm --prefix server run sweep:caches` (report only)
// or `npm --prefix server run sweep:caches -- --apply` (actually delete),
// against LEGATO_DATA_DIR like the server.
//
// Dry run by default, matching this project's stated caution around
// destructive operations elsewhere (tagwrite's mandatory diff before any
// write): report what would be removed, delete only when explicitly told
// to. A dry run opens the database with writes refused (query_only), so it
// neither migrates nor backs up the database it's pointed at, and it's safe
// beside a running server or on a copy of a data dir. Not a read-only open:
// SQLite can't read a WAL database that way without its -shm file, which a
// copy made with `.backup` doesn't have.
//
// The server sweeps the cover and waveform caches on its own, shortly after
// it starts and after each scan (cover/sweepSchedule.ts, #551 and #564), by
// the same rules as this. The stream cache has a size budget instead
// (stream/budget.ts, #423); its orphans are only removed here. --apply
// beside a running server can't see that server's covers being written
// (cover/store.ts's hold), only their rows and files' ages, so stop the
// server first.
const apply = process.argv.includes("--apply");

function openForDryRun(): Database {
  const dbPath = path.join(DATA_DIR, "legato.db");
  if (!existsSync(dbPath)) {
    console.error(`no database at ${dbPath}: set LEGATO_DATA_DIR to the data dir to look at`);
    process.exit(1);
  }
  const db = openSqlite(dbPath);
  db.exec("PRAGMA query_only = ON");
  return db;
}

const db = apply ? openDb() : openForDryRun();

const verb = apply ? "deleted" : "orphan";

console.log(`data dir: ${DATA_DIR}`);
console.log("\ncovers:");
const covers = await sweepCoverCache(db, {
  dryRun: !apply,
  onRemoved: (file) => console.log(`  ${verb}  ${file.path}  (${formatBytes(file.bytes)})`),
});
console.log(
  `covers: ${covers.liveHashes} live hash(es); ${covers.removed} orphan file(s), ${formatBytes(covers.removedBytes)}, ` +
    `${apply ? "deleted" : "would be deleted"}; kept ${covers.kept} in use, ${covers.inUse} stored while it ran, ` +
    `${covers.recent} changed in the last hour and ${covers.other} that aren't covers`,
);
if (covers.refused || covers.error) console.log(describeCoverSweep(covers)!.message);

console.log("\nwaveforms:");
const waveforms = await sweepWaveformCache(db, {
  dryRun: !apply,
  onRemoved: (file) => console.log(`  ${verb}  ${file.path}  (${formatBytes(file.bytes)})`),
});
console.log(
  `waveforms: ${waveforms.liveHashes} live hash(es); ${waveforms.removed} orphan file(s), ${formatBytes(waveforms.removedBytes)}, ` +
    `${apply ? "deleted" : "would be deleted"}; kept ${waveforms.kept} in use, ${waveforms.inUse} back in use by the time it checked again, ` +
    `${waveforms.recent} changed in the last hour and ${waveforms.other} that aren't waveforms`,
);
if (waveforms.refused || waveforms.error) console.log(describeWaveformSweep(waveforms)!.message);

function report(label: string, sweep: SweepReport): void {
  console.log(
    `\n${label}: ${sweep.liveHashCount} live hash(es), ${sweep.orphans.length} orphan file(s), ` +
      `${formatBytes(sweep.orphanBytes)}`,
  );
  for (const orphan of sweep.orphans) {
    console.log(`  ${verb}  ${orphan.path}  (${formatBytes(orphan.bytes)})`);
  }
}

report("streams", await sweepStreamCache(db, { dryRun: !apply }));

console.log(
  apply
    ? "\napplied: the orphans listed above were deleted."
    : "\ndry run: nothing deleted. Re-run with --apply to delete the orphans listed above.",
);

db.close();
