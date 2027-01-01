import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LINUXDEPLOY_COMMIT, PINS, appImageTools, copyName, fetchTool, tauriToolsDir } from "./fetch-appimage-tools.mjs";

// Issue #560: a Linux desktop build's four AppImage tools. A local server
// plays our copy ("/copy/") and the upstream release ("/upstream/"), and the
// retries wait no time at all.
const NO_WAIT = { retryDelaysMs: [0, 0], copyRetryDelaysMs: [0] };
const ELF = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01]), Buffer.from(" the pinned AppRun")]);
const OTHER_ELF = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01]), Buffer.from(" a newer continuous build")]);
const ELF_SHA256 = createHash("sha256").update(ELF).digest("hex");
// What release-assets.githubusercontent.com sent a build on 2026-11-30, with
// status 618, and what the bundler saved as AppRun-aarch64.
const GITHUB_ERROR = '<?xml version="1.0" encoding="utf-8"?><Error><Code>ServerBusy</Code></Error>';

let answers = new Map();
const requests = new Map();
let server;
let base;
let dir;

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.set(req.url, (requests.get(req.url) ?? 0) + 1);
    const list = answers.get(req.url) ?? [{ status: 404, body: "Not Found" }];
    const answer = list[Math.min(requests.get(req.url) - 1, list.length - 1)];
    res.writeHead(answer.status ?? 200, { "content-type": answer.type ?? "application/octet-stream" });
    res.end(answer.body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(async () => {
  answers = new Map();
  requests.clear();
  dir = await mkdtemp(path.join(tmpdir(), "legato-appimage-tools-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

// One tool, as appImageTools() describes it, served from the local server.
const tool = () => ({
  name: "AppRun-aarch64",
  dest: path.join(dir, "AppRun-aarch64"),
  sha256: ELF_SHA256,
  copy: `${base}/copy/AppRun-aarch64-${ELF_SHA256}`,
  upstream: `${base}/upstream/AppRun-aarch64`,
  host: "tauri-apps/binary-releases apprun-old",
});

describe("where the tools go", () => {
  it("uses the names and the release URLs tauri-bundler 2.10.4 looks for", () => {
    const tools = appImageTools("aarch64", "/cache/tauri");
    expect(tools.map((t) => t.dest)).toEqual([
      "/cache/tauri/AppRun-aarch64",
      `/cache/tauri/linuxdeploy-${LINUXDEPLOY_COMMIT}-aarch64.AppImage`,
      "/cache/tauri/linuxdeploy-plugin-appimage.AppImage",
      "/cache/tauri/runtime-aarch64",
    ]);
    expect(tools.map((t) => t.upstream)).toEqual([
      "https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-aarch64",
      "https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-aarch64.AppImage",
      "https://github.com/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/continuous/linuxdeploy-plugin-appimage-aarch64.AppImage",
      "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-aarch64",
    ]);
  });

  it("looks for our copy on media-binaries under a name that carries the pin", () => {
    const [apprun, linuxdeploy, plugin, runtime] = appImageTools("x86_64", "/cache/tauri");
    const copies = "https://github.com/danielbchurchill/legato/releases/download/media-binaries";
    expect(apprun.copy).toBe(`${copies}/AppRun-x86_64-${PINS.x86_64.apprun}`);
    expect(linuxdeploy.copy).toBe(`${copies}/linuxdeploy-07333c6-x86_64-${PINS.x86_64.linuxdeploy}.AppImage`);
    expect(plugin.copy).toBe(`${copies}/linuxdeploy-plugin-appimage-x86_64-${PINS.x86_64.pluginAppImage}.AppImage`);
    expect(runtime.copy).toBe(`${copies}/runtime-x86_64-${PINS.x86_64.runtime}`);
    expect(copyName("runtime-aarch64", "abc")).toBe("runtime-aarch64-abc");
  });

  it("pins all four for both Linux architectures, and nothing else", () => {
    expect(Object.keys(PINS).sort()).toEqual(["aarch64", "x86_64"]);
    for (const pins of Object.values(PINS)) {
      expect(Object.keys(pins).sort()).toEqual(["apprun", "linuxdeploy", "pluginAppImage", "runtime"]);
      for (const sha of Object.values(pins)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(() => appImageTools("armv7", "/cache/tauri")).toThrow(/no AppImage tools pinned for armv7/);
  });

  it("finds the tools directory the way dirs::cache_dir() does", () => {
    expect(tauriToolsDir({ HOME: "/home/runner" })).toBe("/home/runner/.cache/tauri");
    expect(tauriToolsDir({ HOME: "/home/runner", XDG_CACHE_HOME: "/xdg" })).toBe("/xdg/tauri");
    // A relative $XDG_CACHE_HOME is ignored, as dirs-sys ignores it.
    expect(tauriToolsDir({ HOME: "/home/runner", XDG_CACHE_HOME: "cache" })).toBe("/home/runner/.cache/tauri");
  });
});

describe("fetching one", () => {
  it("takes our copy and never asks upstream", async () => {
    answers.set(`/copy/AppRun-aarch64-${ELF_SHA256}`, [{ body: ELF }]);
    await fetchTool(tool(), { workDir: dir, ...NO_WAIT });
    expect(await readFile(path.join(dir, "AppRun-aarch64"))).toEqual(ELF);
    expect(requests.has("/upstream/AppRun-aarch64")).toBe(false);
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining("::warning"));
  });

  it("warns on the run when our copy is missing, naming the file to upload", async () => {
    answers.set("/upstream/AppRun-aarch64", [{ body: ELF }]);
    await fetchTool(tool(), { workDir: dir, ...NO_WAIT });
    expect(console.log).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^::warning title=[^\\n]*::AppRun-aarch64 came from [^\\n]*AppRun-aarch64-${ELF_SHA256}, upload it[^\\n]*$`)),
    );
  });

  it("leaves it executable, as linuxdeploy needs its plugin to be", async () => {
    answers.set(`/copy/AppRun-aarch64-${ELF_SHA256}`, [{ body: ELF }]);
    await fetchTool(tool(), { workDir: dir, ...NO_WAIT });
    expect((await stat(path.join(dir, "AppRun-aarch64"))).mode & 0o777).toBe(0o755);
  });

  it("asks again after GitHub's 618 and its XML error page, and never keeps the page as the tool", async () => {
    answers.set("/upstream/AppRun-aarch64", [
      { status: 618, type: "application/xml", body: GITHUB_ERROR },
      { type: "application/octet-stream", body: GITHUB_ERROR },
      { body: ELF },
    ]);
    await fetchTool(tool(), { workDir: dir, ...NO_WAIT });
    expect(await readFile(path.join(dir, "AppRun-aarch64"))).toEqual(ELF);
    expect(requests.get("/upstream/AppRun-aarch64")).toBe(3);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("-> HTTP 618; trying again"));
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("-> a web page; trying again"));
  });

  it("fails naming the file when GitHub never sends anything but its error page", async () => {
    answers.set("/upstream/AppRun-aarch64", [{ type: "application/octet-stream", body: GITHUB_ERROR }]);
    await expect(fetchTool(tool(), { workDir: dir, ...NO_WAIT })).rejects.toThrow(
      /^AppRun-aarch64: no source had it\.[\s\S]*sent a web page instead of AppRun-aarch64, 3 times in a row/,
    );
    expect(await readdir(dir)).not.toContain("AppRun-aarch64");
  });

  it("refuses a file that isn't the pinned one from either source, naming the file", async () => {
    answers.set(`/copy/AppRun-aarch64-${ELF_SHA256}`, [{ body: OTHER_ELF }]);
    answers.set("/upstream/AppRun-aarch64", [{ body: OTHER_ELF }]);
    const failure = fetchTool(tool(), { workDir: dir, ...NO_WAIT });
    await expect(failure).rejects.toThrow(/^AppRun-aarch64: no source had it\./);
    await expect(failure).rejects.toThrow(
      new RegExp(
        `our copy: its sha256 is [0-9a-f]{64}, not the pinned ${ELF_SHA256}\\n {2}tauri-apps/binary-releases apprun-old: its sha256 is`,
      ),
    );
  });

  it("leaves a file already in place alone when the fetch fails", async () => {
    await writeFile(path.join(dir, "AppRun-aarch64"), "left by an earlier run");
    answers.set("/upstream/AppRun-aarch64", [{ status: 502, body: "" }]);
    await expect(fetchTool(tool(), { workDir: dir, ...NO_WAIT })).rejects.toThrow(/^AppRun-aarch64: /);
    expect(await readFile(path.join(dir, "AppRun-aarch64"), "utf8")).toBe("left by an earlier run");
  });

  it("replaces a file already in place once the new one matches", async () => {
    await writeFile(path.join(dir, "AppRun-aarch64"), "left by an earlier run");
    answers.set("/upstream/AppRun-aarch64", [{ body: ELF }]);
    await fetchTool(tool(), { workDir: dir, ...NO_WAIT });
    expect(await readFile(path.join(dir, "AppRun-aarch64"))).toEqual(ELF);
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/\[fallback\] our copy didn't have it \(GET \S+ -> HTTP 404\)/));
  });
});
