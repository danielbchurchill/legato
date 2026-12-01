import type { Readable } from "node:stream";

// Issue #373: the desktop app runs its server in a process group of its own
// (src-tauri/src/server_process.rs) and stops that group on its way out. An
// app that's killed outright never gets to: `tauri dev` SIGKILLs it to
// rebuild, and a crash or a force-quit skips the cleanup too. The server is
// left holding the port, the next app's server can't listen on it, and no
// stop signal sent to the app's process tree reaches it any more.
//
// So the app hands its server a pipe as stdin and keeps the other end open
// for as long as it runs. The kernel closes that end however the app goes,
// and the server takes the end of its stdin as a SIGTERM. Since #315 the
// app writes a line down it now and then too (readStdinCommands). Only when
// LEGATO_EXIT_ON_STDIN_CLOSE=1 says stdin is that pipe: a server started
// from a terminal, a service manager or Docker has a TTY, /dev/null or
// nothing there, and must leave it alone.
export const STDIN_LIFELINE_VAR = "LEGATO_EXIT_ON_STDIN_CLOSE";

/** True when it's watching stdin, which calls `stop` once, when it closes. */
export function stopWhenStdinCloses(stop: () => void, env: NodeJS.ProcessEnv = process.env, input?: Readable): boolean {
  if (env[STDIN_LIFELINE_VAR] !== "1") return false;
  // Only now: even looking at process.stdin sets it up.
  const stdin = input ?? process.stdin;
  let stopped = false;
  const once = () => {
    if (stopped) return;
    stopped = true;
    stop();
  };
  stdin.once("end", once);
  stdin.once("close", once);
  stdin.once("error", once);
  // Flowing, so the end is seen. What the app writes is for
  // readStdinCommands below; anything else is dropped.
  stdin.resume();
  return true;
}

// Issue #315: the app also tells its server about a setting that changed
// while it runs, down the same pipe, one line each, so the change needs no
// restart and no route anyone else could call. The only one so far is
// Settings → serving's "network" switch: `mdns on` and `mdns off`.
export type StdinCommand = { kind: "mdns"; on: boolean };

export function parseStdinCommand(line: string): StdinCommand | null {
  const [name, value, ...rest] = line.trim().toLowerCase().split(/\s+/);
  if (name === "mdns" && rest.length === 0 && (value === "on" || value === "off")) return { kind: "mdns", on: value === "on" };
  return null;
}

/** Calls `onCommand` for each line the app writes, from the same pipe and
 * under the same variable as stopWhenStdinCloses. A line it doesn't know
 * goes to `onUnknown` and changes nothing. Call it in the same tick as
 * stopWhenStdinCloses, before stdin's first chunk can go by unread. */
export function readStdinCommands(
  onCommand: (command: StdinCommand) => void,
  onUnknown: (line: string) => void = () => {},
  env: NodeJS.ProcessEnv = process.env,
  input?: Readable,
): boolean {
  if (env[STDIN_LIFELINE_VAR] !== "1") return false;
  const stdin = input ?? process.stdin;
  let pending = "";
  stdin.on("data", (chunk: Buffer | string) => {
    pending += chunk.toString();
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const command = parseStdinCommand(line);
      if (command) onCommand(command);
      else onUnknown(line.trim().slice(0, 80));
    }
  });
  return true;
}
