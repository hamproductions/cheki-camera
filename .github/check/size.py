"""What the page says while it downloads a model that the server sends packed, like GitHub Pages. size.py <url or dist> <picture>"""
import gzip, http.server, mimetypes, re, sys, threading, time
from pathlib import Path
from playwright.sync_api import sync_playwright

place, picture = sys.argv[1], sys.argv[2]
class Packed(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        path = Path(place) / (self.path.split("?")[0].lstrip("/") or "index.html")
        if not path.is_file(): self.send_response(404); self.end_headers(); return
        body = gzip.compress(path.read_bytes(), 1)
        self.send_response(200)
        for name, value in {"Content-Type": mimetypes.guess_type(path.name)[0] or "application/octet-stream", "Content-Encoding": "gzip", "Content-Length": len(body), "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp"}.items(): self.send_header(name, str(value))
        self.end_headers()
        for i in range(0, len(body), 200_000):
            self.wfile.write(body[i:i + 200_000])
            if path.suffix == ".onnx": time.sleep(0.05)
if place.startswith("http"): url = place
else:
    mimetypes.add_type("text/javascript", ".mjs"); mimetypes.add_type("application/wasm", ".wasm")
    server = http.server.ThreadingHTTPServer(("localhost", 3302), Packed); threading.Thread(target=server.serve_forever, daemon=True).start(); url = "http://localhost:3302/"
with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", args=["--no-sandbox", "--mute-audio"])
    page = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block", locale="en-US").new_page()
    page.on("pageerror", lambda e: print("PAGE ERROR", str(e)[:200]))
    page.on("console", lambda m: print("CONSOLE", m.text[:160]) if m.type == "error" else None)
    page.route("**/*", lambda route: route.continue_() if route.request.method in ("GET", "HEAD") else route.abort())
    page.add_init_script("""window.said = new Set(); window.bars = [];
      setInterval(() => { for (const text of document.body?.innerText.match(/Downloading models[^\\n]*/g) ?? []) window.said.add(text); for (const bar of document.querySelectorAll('progress')) if (bar.offsetParent) window.bars.push(bar.value / (bar.max || 1)); }, 15)""")
    page.goto(url); page.wait_for_timeout(500)
    page.set_input_files("#import", picture)
    page.wait_for_function("() => { const all = [...document.querySelectorAll('#photos-grid .photo')]; return all.length === 1 && all.every((x) => x.dataset.state !== 'pending'); }", timeout=90000)
    page.wait_for_timeout(1500)
    said = page.evaluate("[...window.said]"); print("version", page.evaluate("document.getElementById('app-version').textContent"))
    print(said)
    wrong = [t for t in said if (m := re.search(r"(\d+) of (\d+)", t)) and int(m[1]) > int(m[2])]
    print("more than there is:", wrong or "never", "| texts with a total:", sum(" of " in t for t in said), "of", len(said), "| photo", page.evaluate("document.querySelector('#photos-grid .photo').dataset.state"))
    browser.close()
