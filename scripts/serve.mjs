import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HEADERS, MIME_TYPES } from "./headers.mjs";

const dist = join(dirname(fileURLToPath(import.meta.url)), "../dist");

export function serve(port = Number(process.env.PORT || 3200), host = process.env.HOST || "127.0.0.1") {
  return createServer(async (request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    } catch {
      response.writeHead(400).end("Bad request");
      return;
    }
    const file = normalize(join(dist, pathname === "/" ? "index.html" : pathname));
    const info = file.startsWith(dist + sep) ? await stat(file).catch(() => null) : null;
    if (!info?.isFile()) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, { ...HEADERS, "Content-Type": MIME_TYPES[extname(file)] ?? "application/octet-stream", "Content-Length": info.size });
    createReadStream(file).pipe(response);
  }).listen(port, host, () => console.log(`Cheki Camera on http://localhost:${port}`));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) serve();
