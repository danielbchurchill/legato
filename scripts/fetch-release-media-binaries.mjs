#!/usr/bin/env node
// Downloads real ffmpeg + fpcalc (Chromaprint) binaries for issue #102's
// five *server* release targets, into server/dist/<target>/ alongside the
// compiled legato-server binary scripts/compile.ts already puts there —
// so the release workflow (.github/workflows/release.yml) can archive
// each server/dist/<target>/ directory as-is.
//
// This is a sibling to fetch-media-binaries.mjs, not a replacement for it:
// that script feeds the Tauri desktop sidecar (src-tauri/binaries/,
// macOS + Windows only — Linux relies on system ffmpeg there per
// AGENTS.md) and stays exactly as it is. This one is server-release-only,
// covers all five compile targets including both Linux ones (a headless
// install from the install script, #108, has no apt/system ffmpeg
// guarantee the way the Docker image does), and writes to a different destination. Some sources overlap
// (osxexperts.net, gyan.dev, chromaprint's GitHub releases)
// but each fetch here is independent so neither script can break the
// other by being edited.
//
// Run: node scripts/fetch-release-media-binaries.mjs [target...]
// No targets given -> fetches for all five. Requires unzip, tar, and xz
// (via tar -J) on PATH.
//
// ---------------------------------------------------------------------------
// Sources:
//
// Both Mac ffmpeg builds come from our own copy of osxexperts.net's zip
// first, then from osxexperts.net, which has timed out on a runner often
// enough to fail builds and a release (#513). Both Linux builds do the
// same with johnvansickle.com's tarball: it sends runners a web page in
// place of the file (#443), on 2026-11-28 to a build on main and to its
// rerun, so each refusal costs a rerun by hand. The Windows build does the
// same with gyan.dev's zip (#523): gyan.dev hasn't failed a build, but it's
// one person's site with an unversioned URL, so without a copy each release
// shipped whatever it served that day. See FFMPEG_COPY below.
//
// fpcalc has no copy. It comes from chromaprint's own release assets on
// GitHub, a versioned tag on the same host and CDN as our copy, so a copy
// would fail exactly when the original does.
//
// ffmpeg / darwin-arm64 — osxexperts.net, same as fetch-media-binaries.mjs
//   (see that file's header for why: no arm64 build from ffmpeg.org or
//   evermeet.cx exists). sha256-checked against a pinned reference, soft
//   warning only on mismatch — this source's URL is unversioned and drifts.
//   Our copy is the pinned build, so it has to match.
//
// ffmpeg / darwin-x64-baseline — osxexperts.net's Intel build
//   (ffmpeg80intel.zip, ffmpeg 8.0), sha256-checked against the hash the
//   site publishes for the extracted binary, which is pinned below and was
//   matched by hand on 2026-10-12. Unlike the arm64 build, a mismatch here
//   fails the release: this URL names its version, so a different hash
//   means a different file, not a newer build.
//   It was evermeet.cx, GPG-signed, as fetch-media-binaries.mjs still uses
//   for local packaging. The first v0.1.0 release run failed three times on
//   it: evermeet.cx redirects downloads to a mirror that answers a second
//   request from the same address with HTTP 429 for minutes on end, and the
//   signature is always the second request. A release runner can't wait
//   that out, so the release takes the source it can rely on.
//
// ffmpeg / windows-x64-baseline — gyan.dev's release-essentials build.
//   Our copy of the pinned zip first, held to the archive's sha256 pinned
//   below; then gyan.dev itself, sha256-checked against the checksum it
//   publishes beside the zip, as fetch-media-binaries.mjs does. That URL is
//   unversioned and always serves the latest release, so a download that
//   doesn't match the pin only gets a warning there.
//
// ffmpeg / linux-x64-baseline, linux-arm64 — johnvansickle.com
//   (https://johnvansickle.com/ffmpeg/), the static-build source ffmpeg's
//   own community widely points to for Linux (no official ffmpeg.org
//   Linux binaries exist — Linux is normally a distro-package install,
//   which is exactly what a static binary here is standing in for).
//   Our copy of the pinned tarball first, held to the archive's sha256
//   pinned below; then johnvansickle.com itself, md5-checked against the
//   checksum it publishes alongside each archive. That URL is unversioned
//   and always serves the latest release, so a download that doesn't match
//   the pin only gets a warning there, as osxexperts.net's arm64 build
//   does: the copy is what keeps builds on the pinned ffmpeg.
//
// fpcalc (Chromaprint), all five targets — chromaprint's own GitHub
//   releases, same source and same "record, don't fail" approach (no
//   official checksums published) as fetch-media-binaries.mjs.
// ---------------------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
// Retries a refusal (a 429, a 5xx, or a web page in place of the file)
// before failing; see that file for why.
import { COPY_RETRY_DELAYS_MS, download, downloadFromFirst, fetchText } from "./release-fetch.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(REPO_ROOT, "server", "dist");


// Same reference hash and same reasoning as fetch-media-binaries.mjs — see
// that file's header comment for how/when this was captured.
const OSXEXPERTS_FFMPEG_ARM64_URL = "https://www.osxexperts.net/ffmpeg9arm.zip";
const OSXEXPERTS_FFMPEG_ARM64_SHA256 = "591260c945d0eef150e3bf82b0ef988bd36a9cecc18ff05d6679617159f0a95e";
// The hash osxexperts.net publishes for ffmpeg80intel.zip's extracted
// binary, matched against a real download on 2026-10-12.
const OSXEXPERTS_FFMPEG_X64_URL = "https://www.osxexperts.net/ffmpeg80intel.zip";
const OSXEXPERTS_FFMPEG_X64_SHA256 = "df3f1e3facdc1ae0ad0bd898cdfb072fbc9641bf47b11f172844525a05db8d11";
// The sha256 of johnvansickle.com's release tarball for each architecture,
// the whole archive rather than the binary inside, since the archive is
// what johnvansickle.com's own md5 covers. Both are ffmpeg 7.0.2, taken on
// 2026-11-28 after their md5 matched johnvansickle.com's, and their ffmpeg
// is byte for byte the one the builds before had shipped.
const JOHNVANSICKLE_FFMPEG_SHA256 = {
  amd64: "abda8d77ce8309141f83ab8edf0596834087c52467f6badf376a6a2a4c87cf67",
  arm64: "f4149bb2b0784e30e99bdda85471c9b5930d3402014e934a5098b41d0f7201b1",
};
// The sha256 of gyan.dev's release-essentials zip, the whole archive, which
// is what gyan.dev's own .sha256 covers. ffmpeg 9.1, taken on 2026-11-30
// after it matched gyan.dev's checksum; its ffmpeg.exe is byte for byte the
// one v0.5.3 shipped.
const GYAN_FFMPEG_URL = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
const GYAN_FFMPEG_SHA256 = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";

// Our own copy of every pinned archive above (#513), as assets of this
// repository's media-binaries release, each exactly as its host serves it:
// osxexperts.net's zips named <zip>-<pinned sha256>.zip,
// johnvansickle.com's tarballs named
// ffmpeg-release-<arch>-static-<pinned sha256>.tar.xz, and gyan.dev's zip
// named ffmpeg-release-essentials-<pinned sha256>.zip. The name carries
// the pin, so a changed pin finds no copy (a 404, asked once) and falls
// back to the host until the new archive is uploaded. The release is a prerelease never marked
// latest, so releases/latest (install.sh, the desktop updater, the site)
// never names it, and the server's update check skips both prereleases and
// tags that aren't versions.
//
// When a pin above changes, upload the archive it pins, with gh signed in
// to an account that can write this repository's releases, and add it to
// the release's notes. For a Mac zip:
//
//   zip=ffmpeg9arm                       # or ffmpeg80intel
//   sha=<the new pin>
//   cd "$(mktemp -d)"
//   curl -fsSLo "$zip.zip" "https://www.osxexperts.net/$zip.zip"
//   unzip -q "$zip.zip" -d x && shasum -a 256 x/ffmpeg   # has to print $sha
//   cp "$zip.zip" "$zip-$sha.zip"
//   gh release upload media-binaries "$zip-$sha.zip" --repo danielbchurchill/legato
//
// For a Linux tarball, the pin is the archive's own sha256, taken from a
// download whose md5 matches johnvansickle.com's. johnvansickle.com turns
// some addresses away with a web page, which the md5 won't match, so fetch
// it from a machine it answers:
//
//   arch=amd64                           # or arm64
//   f=ffmpeg-release-$arch-static.tar.xz
//   cd "$(mktemp -d)"
//   curl -fsSLO "https://johnvansickle.com/ffmpeg/releases/$f"
//   curl -fsSL "https://johnvansickle.com/ffmpeg/releases/$f.md5"   # has to match:
//   md5sum "$f"                          # md5 -q "$f" on a Mac
//   sha=$(shasum -a 256 "$f" | cut -d' ' -f1)   # the new pin
//   cp "$f" "ffmpeg-release-$arch-static-$sha.tar.xz"
//   gh release upload media-binaries "ffmpeg-release-$arch-static-$sha.tar.xz" --repo danielbchurchill/legato
//
// For the Windows zip, the pin is the archive's own sha256, which gyan.dev
// publishes beside it:
//
//   f=ffmpeg-release-essentials.zip
//   cd "$(mktemp -d)"
//   curl -fsSLO "https://www.gyan.dev/ffmpeg/builds/$f"
//   curl -fsSL "https://www.gyan.dev/ffmpeg/builds/$f.sha256"   # has to match:
//   sha=$(shasum -a 256 "$f" | cut -d' ' -f1)   # the new pin
//   cp "$f" "ffmpeg-release-essentials-$sha.zip"
//   gh release upload media-binaries "ffmpeg-release-essentials-$sha.zip" --repo danielbchurchill/legato
//
// Keep the old asset: rerunning an older tag's build still asks for it. If
// the release itself is ever gone, it was made with
//
//   gh release create media-binaries --repo danielbchurchill/legato \
//     --prerelease --latest=false --target main \
//     --title "Media binaries for CI (not a Legato release)" --notes-file notes.md
//
// where notes.md says what each archive is and where it came from, that
// this isn't a Legato release, and carries THIRD_PARTY_NOTICES.md's FFmpeg
// licence note; then the upload above for each pin.
const FFMPEG_COPY = "https://github.com/danielbchurchill/legato/releases/download/media-binaries";

const RELEASE_TARGETS = ["linux-x64-baseline", "linux-arm64", "darwin-arm64", "darwin-x64-baseline", "windows-x64-baseline"];
const WINDOWS_TARGETS = new Set(["windows-x64-baseline"]);
const exeSuffix = (target) => (WINDOWS_TARGETS.has(target) ? ".exe" : "");

async function hashFile(algo, filePath) {
  const hash = createHash(algo);
  await pipeline(createReadStream(filePath), hash);
  return hash.digest("hex");
}

async function extractArchive(archivePath, destDir) {
  await mkdir(destDir, { recursive: true });
  if (archivePath.endsWith(".zip")) {
    const r = spawnSync("unzip", ["-o", "-q", archivePath, "-d", destDir], { stdio: "inherit" });
    if (r.status !== 0) throw new Error(`unzip failed for ${archivePath}`);
  } else if (archivePath.endsWith(".tar.gz") || archivePath.endsWith(".tgz")) {
    const r = spawnSync("tar", ["-xzf", archivePath, "-C", destDir], { stdio: "inherit" });
    if (r.status !== 0) throw new Error(`tar failed for ${archivePath}`);
  } else if (archivePath.endsWith(".tar.xz")) {
    const r = spawnSync("tar", ["-xJf", archivePath, "-C", destDir], { stdio: "inherit" });
    if (r.status !== 0) throw new Error(`tar failed for ${archivePath}`);
  } else {
    throw new Error(`don't know how to extract ${archivePath}`);
  }
}

// Every archive here nests its binary under a version/platform-named
// folder that changes release to release — see fetch-media-binaries.mjs's
// identical helper for why this searches by basename instead.
async function findFile(root, basename) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "__MACOSX") continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const found = await findFile(full, basename);
      if (found) return found;
    } else if (entry.name === basename) {
      return full;
    }
  }
  return null;
}

// Our copy first, then osxexperts.net (see FFMPEG_COPY). The copy is
// the pinned build, so its ffmpeg has to match the pin even where
// osxexperts.net's only gets a warning.
async function fetchFfmpegOsxExperts(workDir, { url, sha256, strict }) {
  console.log("  source: our copy of osxexperts.net's zip, then osxexperts.net (community, sha256-checked)");
  const ffmpegIn = (name, mustMatch) => async (zipPath) => {
    const extractDir = path.join(workDir, `${name}-extracted`);
    await extractArchive(zipPath, extractDir);
    const bin = await findFile(extractDir, "ffmpeg");
    if (!bin) throw new Error("the zip has no 'ffmpeg' binary");
    const actual = await hashFile("sha256", bin);
    if (actual === sha256) {
      console.log("  [ok] sha256 matches the reference");
    } else if (mustMatch) {
      throw new Error(`the extracted ffmpeg's sha256 is ${actual}, not the pinned ${sha256}`);
    } else {
      console.warn(`  [warn] sha256 mismatch against the pinned reference — osxexperts.net's unversioned URL likely shipped a newer build.`);
    }
    return bin;
  };
  return downloadFromFirst([
    {
      name: "our copy",
      url: `${FFMPEG_COPY}/${path.posix.basename(url, ".zip")}-${sha256}.zip`,
      dest: path.join(workDir, "copy.zip"),
      retryDelaysMs: COPY_RETRY_DELAYS_MS,
      check: ffmpegIn("copy", true),
    },
    { name: "osxexperts.net", url, dest: path.join(workDir, "osxexperts.zip"), check: ffmpegIn("osxexperts", strict) },
  ]);
}

// Our copy first, then gyan.dev (see FFMPEG_COPY). The copy has to be the
// pinned zip; gyan.dev's has to match the sha256 it publishes, and only
// gets a warning when it isn't the pinned one.
async function fetchFfmpegGyan(workDir) {
  console.log("  source: our copy of gyan.dev's zip, then gyan.dev (official Windows build, sha256-pinned and checked)");
  const ffmpegIn = async (zipPath, extractName) => {
    const extractDir = path.join(workDir, `${extractName}-extracted`);
    await extractArchive(zipPath, extractDir);
    const bin = await findFile(extractDir, "ffmpeg.exe");
    if (!bin) throw new Error("the zip has no bin/ffmpeg.exe");
    return bin;
  };
  return downloadFromFirst([
    {
      name: "our copy",
      url: `${FFMPEG_COPY}/${path.posix.basename(GYAN_FFMPEG_URL, ".zip")}-${GYAN_FFMPEG_SHA256}.zip`,
      dest: path.join(workDir, "copy.zip"),
      retryDelaysMs: COPY_RETRY_DELAYS_MS,
      check: async (zipPath) => {
        const actual = await hashFile("sha256", zipPath);
        if (actual !== GYAN_FFMPEG_SHA256) throw new Error(`the zip's sha256 is ${actual}, not the pinned ${GYAN_FFMPEG_SHA256}`);
        console.log("  [ok] sha256 matches the pinned zip");
        return ffmpegIn(zipPath, "copy");
      },
    },
    {
      name: "gyan.dev",
      url: GYAN_FFMPEG_URL,
      dest: path.join(workDir, "gyan.zip"),
      check: async (zipPath) => {
        const expected = (await fetchText(`${GYAN_FFMPEG_URL}.sha256`)).trim().split(/\s+/)[0];
        const actual = await hashFile("sha256", zipPath);
        if (actual !== expected) {
          throw new Error(`gyan.dev sha256 mismatch, so this download isn't used.\n  expected: ${expected}\n  got:      ${actual}`);
        }
        console.log("  [ok] sha256 verified against gyan.dev's published checksum");
        if (actual !== GYAN_FFMPEG_SHA256) {
          console.warn("  [warn] not the pinned zip: gyan.dev's unversioned URL has likely moved to a newer release.");
        }
        return ffmpegIn(zipPath, "gyan");
      },
    },
  ]);
}

// Our copy first, then johnvansickle.com (see FFMPEG_COPY). The copy has
// to be the pinned archive; johnvansickle.com's has to match the md5 it
// publishes, and only gets a warning when it isn't the pinned one.
async function fetchFfmpegJohnVanSickle(workDir, arch) {
  console.log(`  source: our copy of johnvansickle.com's tarball, then johnvansickle.com (static Linux build, sha256-pinned, md5-checked)`);
  const name = `ffmpeg-release-${arch}-static`;
  const archiveUrl = `https://johnvansickle.com/ffmpeg/releases/${name}.tar.xz`;
  const sha256 = JOHNVANSICKLE_FFMPEG_SHA256[arch];
  const ffmpegIn = async (archivePath, extractName) => {
    const extractDir = path.join(workDir, `${extractName}-extracted`);
    await extractArchive(archivePath, extractDir);
    const bin = await findFile(extractDir, "ffmpeg");
    if (!bin) throw new Error(`the ${arch} archive has no 'ffmpeg' binary`);
    return bin;
  };
  return downloadFromFirst([
    {
      name: "our copy",
      url: `${FFMPEG_COPY}/${name}-${sha256}.tar.xz`,
      dest: path.join(workDir, "copy.tar.xz"),
      retryDelaysMs: COPY_RETRY_DELAYS_MS,
      check: async (archivePath) => {
        const actual = await hashFile("sha256", archivePath);
        if (actual !== sha256) throw new Error(`the archive's sha256 is ${actual}, not the pinned ${sha256}`);
        console.log("  [ok] sha256 matches the pinned archive");
        return ffmpegIn(archivePath, "copy");
      },
    },
    {
      name: "johnvansickle.com",
      url: archiveUrl,
      dest: path.join(workDir, "johnvansickle.tar.xz"),
      check: async (archivePath) => {
        const expected = (await fetchText(`${archiveUrl}.md5`)).trim().split(/\s+/)[0];
        const actual = await hashFile("md5", archivePath);
        if (actual !== expected) {
          throw new Error(`md5 mismatch for ${arch}, so this download isn't used.\n  expected: ${expected}\n  got:      ${actual}`);
        }
        console.log("  [ok] md5 verified against johnvansickle.com's published checksum");
        if ((await hashFile("sha256", archivePath)) !== sha256) {
          console.warn("  [warn] not the pinned archive: johnvansickle.com's unversioned URL has likely moved to a newer release.");
        }
        return ffmpegIn(archivePath, "johnvansickle");
      },
    },
  ]);
}

async function fetchChromaprintAsset(workDir, assetPattern, binaryName) {
  const release = JSON.parse(await fetchText("https://api.github.com/repos/acoustid/chromaprint/releases/latest"));
  const asset = release.assets.find((a) => assetPattern.test(a.name));
  if (!asset) throw new Error(`no chromaprint release asset matching ${assetPattern} in ${release.tag_name}`);
  console.log(`  fetching fpcalc (${release.tag_name}) from ${asset.browser_download_url}`);
  const archivePath = path.join(workDir, asset.name);
  await download(asset.browser_download_url, archivePath);
  console.log(`  [info] no official checksum published for chromaprint releases — recorded sha256: ${await hashFile("sha256", archivePath)}`);
  const extractDir = path.join(workDir, "extracted");
  await extractArchive(archivePath, extractDir);
  const bin = await findFile(extractDir, binaryName);
  if (!bin) throw new Error(`${asset.name} did not contain a '${binaryName}' binary`);
  return bin;
}

async function place(sourcePath, target, binaryName) {
  const destDir = path.join(OUT_DIR, target);
  await mkdir(destDir, { recursive: true });
  const destPath = path.join(destDir, `${binaryName}${exeSuffix(target)}`);
  await pipeline(createReadStream(sourcePath), createWriteStream(destPath));
  await chmod(destPath, 0o755);
  return destPath;
}

const FFMPEG_FETCHERS = {
  "darwin-arm64": (workDir) =>
    fetchFfmpegOsxExperts(workDir, { url: OSXEXPERTS_FFMPEG_ARM64_URL, sha256: OSXEXPERTS_FFMPEG_ARM64_SHA256, strict: false }),
  "darwin-x64-baseline": (workDir) =>
    fetchFfmpegOsxExperts(workDir, { url: OSXEXPERTS_FFMPEG_X64_URL, sha256: OSXEXPERTS_FFMPEG_X64_SHA256, strict: true }),
  "windows-x64-baseline": fetchFfmpegGyan,
  "linux-x64-baseline": (workDir) => fetchFfmpegJohnVanSickle(workDir, "amd64"),
  "linux-arm64": (workDir) => fetchFfmpegJohnVanSickle(workDir, "arm64"),
};

const FPCALC_ASSET_PATTERNS = {
  "darwin-arm64": /-macos-universal\.tar\.gz$/,
  "darwin-x64-baseline": /-macos-universal\.tar\.gz$/,
  "windows-x64-baseline": /-windows-x86_64\.zip$/,
  "linux-x64-baseline": /-linux-x86_64\.tar\.gz$/,
  "linux-arm64": /-linux-arm64\.tar\.gz$/,
};

async function main() {
  const requested = process.argv.slice(2);
  const targets = requested.length > 0 ? requested : RELEASE_TARGETS;
  for (const t of targets) {
    if (!RELEASE_TARGETS.includes(t)) {
      throw new Error(`unknown target "${t}" — expected one of: ${RELEASE_TARGETS.join(", ")}`);
    }
  }

  await mkdir(OUT_DIR, { recursive: true });
  const manifest = [];

  const withWorkDir = async (label, fn) => {
    console.log(`\n${label}`);
    const workDir = await mkdtemp(path.join(tmpdir(), "legato-release-media-binaries-"));
    try {
      return await fn(workDir);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  };

  for (const target of targets) {
    await withWorkDir(`ffmpeg: ${target}`, async (workDir) => {
      const bin = await FFMPEG_FETCHERS[target](workDir);
      const destPath = await place(bin, target, "ffmpeg");
      manifest.push({ path: path.relative(OUT_DIR, destPath), sha256: await hashFile("sha256", destPath) });
      console.log(`  -> ${path.relative(REPO_ROOT, destPath)}`);
    });

    await withWorkDir(`fpcalc: ${target}`, async (workDir) => {
      const bin = await fetchChromaprintAsset(workDir, FPCALC_ASSET_PATTERNS[target], `fpcalc${exeSuffix(target)}`);
      const destPath = await place(bin, target, "fpcalc");
      manifest.push({ path: path.relative(OUT_DIR, destPath), sha256: await hashFile("sha256", destPath) });
      console.log(`  -> ${path.relative(REPO_ROOT, destPath)}`);
    });
  }

  const manifestPath = path.join(OUT_DIR, "MEDIA-BINARIES.sha256");
  await writeFile(manifestPath, manifest.map((m) => `${m.sha256}  ${m.path}`).join("\n") + "\n");
  console.log(`\nDone. Binaries under ${path.relative(REPO_ROOT, OUT_DIR)}/<target>/, manifest at ${path.relative(REPO_ROOT, manifestPath)}.`);
}

main().catch((err) => {
  console.error(`\nfetch-release-media-binaries failed: ${err.message}`);
  process.exit(1);
});
