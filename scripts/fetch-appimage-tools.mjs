#!/usr/bin/env node
// The four files a Linux desktop build needs to make its AppImage (#560),
// fetched before `tauri build` so that nothing in the build downloads them.
//
// `tauri build --bundles appimage` downloads three tools the first time it
// runs on a machine, with no checksum and no retry, and appimagetool
// downloads the fourth, the runtime at the front of every AppImage, each
// time it packs one. On 2026-11-30 that failed three builds. GitHub answered
// AppRun-aarch64 with an XML error page, which the bundler saved as the file
// and packed into an AppImage that couldn't start; only "the app starts its
// own server" caught it. Twice more it answered the runtime with "status
// code 618". Two of the four come from a `continuous` release, so two builds
// of one tag could carry different loaders, and nothing recorded which.
//
// Here each comes from our own copy first, then its upstream release, through
// release-fetch.mjs's download(), which asks again after a 429, a 5xx or
// anything above it (618 included), a dropped connection, or a web page where
// the file belongs. From either source it has to match the sha256 pinned
// below, or the job fails naming the file.
//
// Where they go, read from tauri-bundler 2.10.4, the bundler inside
// @tauri-apps/cli 2.12.4 (package-lock.json; the build log's User-Agent says
// tauri-bundler/2.10.4), src/bundle/linux/appimage/linuxdeploy.rs:
//   * bundle_project() keeps the tools in dirs::cache_dir()/tauri, which is
//     $XDG_CACHE_HOME/tauri, or ~/.cache/tauri when that isn't set. Only
//     tauri.conf.json's bundle.useLocalToolsDir moves them, and this repo
//     doesn't set it.
//   * prepare_tools() downloads each of these only when it isn't there yet:
//       AppRun-<arch>                          from apprun-old
//       linuxdeploy-07333c6-<arch>.AppImage    from linuxdeploy-07333c6
//       linuxdeploy-plugin-appimage.AppImage   from continuous, no arch in the name
//     <arch> is the target triple's first part, x86_64 or aarch64.
//   * linuxdeploy at 07333c6 (src/plugin/plugin.cpp, findPlugins()) searches
//     its own AppImage's directory before its bundled plugins and keeps the
//     first one it finds, so this plugin runs, not the older one inside
//     linuxdeploy.
// The runtime: linuxdeploy-plugin-appimage passes $LDAI_RUNTIME_FILE to
// appimagetool as --runtime-file (src/main.cpp, since fe5e429 in 2023), and
// appimagetool, at 8c8c91f inside the pinned plugin, reads that file instead
// of downloading runtime-<arch> (src/appimagetool.c, the runtime_file branch
// before sfs_mksquashfs). So the runtime goes beside the tools as
// runtime-<arch>, and this script gives desktop.yml's "build the app" its
// path as the step output `runtime`.
//
// "build the app" fails when its log has a `Downloading [tauri_bundler` or
// `Downloading runtime file` line. A newer Tauri CLI that wants other files,
// such as another linuxdeploy commit, fails there, naming the URL.
//
// Run: node scripts/fetch-appimage-tools.mjs --target <x86_64|aarch64>-unknown-linux-gnu [--tools-dir <dir>]

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, chmod, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { COPY_RETRY_DELAYS_MS, RETRY_DELAYS_MS, downloadFromFirst } from "./release-fetch.mjs";

// The linuxdeploy build tauri-bundler 2.10.4 asks for
// (LINUXDEPLOY_COMMIT_HASH in prepare_tools()).
export const LINUXDEPLOY_COMMIT = "07333c6";

// The sha256 of each file as its release serves it, which is also the digest
// GitHub lists for the asset. All eight are the files v0.5.3's release run
// downloaded on 2026-11-30, except the plugin's: its continuous assets were
// rebuilt and replaced on 2026-12-01 at 14:37 UTC from the same commit
// (536b068), which failed every Linux build until it was re-pinned to them.
// The runtime's were last replaced on 2026-10-19, and their sizes match that
// run's log. The runtime inside v0.5.3's AppImages is this one byte for byte,
// apart from the 16-byte .digest_md5 section appimagetool fills in.
//
// Bumping one:
//   1. Read the new file's digest from its release, for example
//        gh api repos/AppImage/type2-runtime/releases/tags/continuous \
//          --jq '.assets[] | "\(.name) \(.digest)"'
//      and check it against a download of your own with shasum -a 256.
//   2. Change the pin here.
//   3. Before merging, upload the file to this repository's media-binaries release under its
//      copy name (copyName() below: the upstream name with the pin before any
//      .AppImage), and add a line for it to that release's notes:
//        f=runtime-x86_64 sha=<the new pin>
//        cd "$(mktemp -d)"
//        curl -fsSLo "$f" https://github.com/AppImage/type2-runtime/releases/download/continuous/$f
//        shasum -a 256 "$f"                      # has to print $sha
//        cp "$f" "$f-$sha"
//        gh release upload media-binaries "$f-$sha" --repo danielbchurchill/legato
//      Keep the old asset: rerunning an older tag's build still asks for it.
// The upload isn't optional. linuxdeploy-plugin-appimage rebuilds its
// continuous assets on the 1st of every month, from the same commit but never
// to the same bytes, so without our copy its pin lasts until then. That failed
// every Linux build on 2026-12-01 and again on 2027-01-01, when none of the
// eight had been uploaded. All eight are there now, so a pin needs changing
// only for a newer tool, not because upstream moved on. A build that had to go
// upstream says so in a warning on its run.
// An older build of the plugin is still in its CI run's artifacts for 90 days:
//   gh api "repos/linuxdeploy/linuxdeploy-plugin-appimage/actions/runs?event=schedule"
// For a new linuxdeploy commit, change LINUXDEPLOY_COMMIT as well; the copy
// name carries it.
export const PINS = {
  x86_64: {
    apprun: "f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f",
    linuxdeploy: "36a2d7e274d12e1050d0e9ecfe11d339ed54720b2bec464c286d53f8b07f5c62",
    pluginAppImage: "31e9f25d8f6169cd27cf443facf36232f95a47dd890b007adcda375cacc1b098",
    runtime: "617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46",
  },
  aarch64: {
    apprun: "072f17c0895a85c490282fe5395c5007e5fc75da727e553b3b8fb680feb11578",
    linuxdeploy: "556ab80baa98e600aa80f0dcedfb70bca0e1ce7e9f147fb345be3fcc3e91b2b1",
    pluginAppImage: "158b3310cc30fbebd934accc0d14a4975125882ad45a52623b7d8bccb0be7d7d",
    runtime: "9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900",
  },
};

// The media-binaries prerelease (see fetch-release-media-binaries.mjs's
// FFMPEG_COPY): a prerelease never marked latest, so nothing that reads
// releases/latest names it.
const COPY_BASE = "https://github.com/danielbchurchill/legato/releases/download/media-binaries";

// "AppRun-x86_64" -> "AppRun-x86_64-<sha>",
// "linuxdeploy-07333c6-x86_64.AppImage" -> "linuxdeploy-07333c6-x86_64-<sha>.AppImage".
export function copyName(upstreamName, sha256) {
  const ext = upstreamName.endsWith(".AppImage") ? ".AppImage" : "";
  return `${upstreamName.slice(0, upstreamName.length - ext.length)}-${sha256}${ext}`;
}

// What the bundler and appimagetool want for one architecture, each as
//   { name, dest, sha256, copy, upstream, host }
// where name is the file's name in the tools directory.
export function appImageTools(arch, toolsDir) {
  const pins = PINS[arch];
  if (!pins) throw new Error(`no AppImage tools pinned for ${arch}; expected one of ${Object.keys(PINS).join(", ")}`);
  const gh = (repo, tag, asset) => `https://github.com/${repo}/releases/download/${tag}/${asset}`;
  const tool = (name, repo, tag, asset, sha256, copyAs = asset) => ({
    name,
    dest: path.join(toolsDir, name),
    sha256,
    copy: `${COPY_BASE}/${copyName(copyAs, sha256)}`,
    upstream: gh(repo, tag, asset),
    host: `${repo} ${tag}`,
  });
  return [
    tool(`AppRun-${arch}`, "tauri-apps/binary-releases", "apprun-old", `AppRun-${arch}`, pins.apprun),
    tool(
      `linuxdeploy-${LINUXDEPLOY_COMMIT}-${arch}.AppImage`,
      "tauri-apps/binary-releases",
      `linuxdeploy-${LINUXDEPLOY_COMMIT}`,
      `linuxdeploy-${arch}.AppImage`,
      pins.linuxdeploy,
      `linuxdeploy-${LINUXDEPLOY_COMMIT}-${arch}.AppImage`,
    ),
    tool(
      "linuxdeploy-plugin-appimage.AppImage",
      "linuxdeploy/linuxdeploy-plugin-appimage",
      "continuous",
      `linuxdeploy-plugin-appimage-${arch}.AppImage`,
      pins.pluginAppImage,
    ),
    tool(`runtime-${arch}`, "AppImage/type2-runtime", "continuous", `runtime-${arch}`, pins.runtime),
  ];
}

async function sha256Of(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

// One tool into place: our copy, then upstream, each held to the pin. It's
// downloaded into workDir, which has to be on the tools directory's file
// system, and renamed over dest only once it matches, so a failed fetch
// leaves nothing half-written where the bundler looks.
export async function fetchTool(tool, { workDir, retryDelaysMs = RETRY_DELAYS_MS, copyRetryDelaysMs = COPY_RETRY_DELAYS_MS }) {
  const pinned = async (file) => {
    const actual = await sha256Of(file);
    if (actual !== tool.sha256) throw new Error(`its sha256 is ${actual}, not the pinned ${tool.sha256}`);
    console.log(`  [ok] sha256 matches the pin`);
    return file;
  };
  const copyDest = path.join(workDir, `${tool.name}.copy`);
  let file;
  try {
    file = await downloadFromFirst([
      { name: "our copy", url: tool.copy, dest: copyDest, retryDelaysMs: copyRetryDelaysMs, check: pinned },
      { name: tool.host, url: tool.upstream, dest: path.join(workDir, `${tool.name}.upstream`), retryDelaysMs, check: pinned },
    ]);
  } catch (err) {
    throw new Error(`${tool.name}: ${err.message}`);
  }
  // Annotated on the run, because a build that got the file from upstream
  // passes, and would go on passing until the day upstream replaces it.
  if (file !== copyDest) {
    const missing = path.posix.basename(new URL(tool.copy).pathname);
    console.log(
      `::warning title=AppImage tool not from our copy::${tool.name} came from ${tool.host}. If media-binaries has no ${missing}, upload it: scripts/fetch-appimage-tools.mjs says how, beside the pins.`,
    );
  }
  await chmod(file, 0o755);
  await rename(file, tool.dest);
}

// dirs::cache_dir() on Linux, as tauri-bundler resolves it: an absolute
// $XDG_CACHE_HOME, or ~/.cache.
export function tauriToolsDir(env = process.env) {
  const xdg = env.XDG_CACHE_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(env.HOME || homedir(), ".cache"), "tauri");
}

async function main() {
  const { values } = parseArgs({ options: { target: { type: "string" }, "tools-dir": { type: "string" } } });
  const target = values.target ?? "";
  if (!/-linux-/.test(target)) throw new Error(`--target has to be a Linux target triple, not "${target}"`);
  const toolsDir = path.resolve(values["tools-dir"] ?? tauriToolsDir());
  const tools = appImageTools(target.split("-")[0], toolsDir);

  await mkdir(toolsDir, { recursive: true });
  const workDir = await mkdtemp(path.join(toolsDir, ".fetch-"));
  try {
    for (const tool of tools) {
      console.log(`\n${tool.name} (pinned ${tool.sha256})`);
      await fetchTool(tool, { workDir });
      console.log(`  -> ${tool.dest}`);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }

  const runtime = tools.find((tool) => tool.name.startsWith("runtime-")).dest;
  console.log(`\nAll four in ${toolsDir}. appimagetool's runtime: ${runtime} (LDAI_RUNTIME_FILE)`);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `runtime=${runtime}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`\nfetch-appimage-tools failed: ${err.message}`);
    process.exit(1);
  });
}
