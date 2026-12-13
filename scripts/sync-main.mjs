import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const at = args.indexOf("--target");
const target = path.resolve(at < 0 ? path.join(source, "../oshi-diary") : args[at + 1] ?? "");
if (at >= 0) args.splice(at, 2);
const script = path.join(target, "scripts/sync-camera-imaging.mjs");
if (!existsSync(script)) throw new Error("No imaging sync script at " + script);
const result = spawnSync(process.execPath, [script, "--source", source, ...args], { stdio: "inherit", env: { ...process.env, DO_NOT_TRACK: "1" } });
if (result.error) throw result.error;
process.exit(result.status ?? 1);

