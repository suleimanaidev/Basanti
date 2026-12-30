/**
 * Starts the Next.js dev server and the Voice Agent relay together.
 * `npm run dev` runs this script.
 */
import { spawn } from "node:child_process";
import process from "node:process";

const isWin = process.platform === "win32";
const children = [];
let shuttingDown = false;

function killTree(child) {
  if (!child || !child.pid) return;
  if (isWin) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* ignore */
    }
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 400);
}

function start(name, command, args, shell = false) {
  const child = spawn(command, args, {
    stdio: "inherit",
    env: process.env,
    shell,
  });
  children.push(child);
  child.on("error", (err) => {
    console.error(`[dev] failed to start ${name}: ${err.message}`);
    shutdown(1);
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.log(`[dev] ${name} exited (${code ?? signal ?? "unknown"})`);
    shutdown(code ?? 1);
  });
  return child;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log("[dev] starting Next.js and the Voice Agent relay…");
if (isWin) {
  start("next", process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npm run dev:next"]);
} else {
  start("next", "npm", ["run", "dev:next"]);
}
start("relay", process.execPath, ["relay/agent-relay.mts"]);
