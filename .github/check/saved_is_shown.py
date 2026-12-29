"""Crops a photo while the storage is full, hides the faces afterwards, and compares what "Save all" hands out with what the photo page shows.

    python saved_is_shown.py <dist> <pictures> <out> <port>
"""
import json
import subprocess
import sys
import time
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright

dist, pictures, out, port = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), int(sys.argv[4])
out.mkdir(parents=True, exist_ok=True)
URL = sys.argv[1] if sys.argv[1].startswith("http") else f"http://localhost:{port}"
READ = """() => new Promise((r) => { const o = indexedDB.open("cheki-camera", 1); o.onsuccess = () => { const q = o.result.transaction("photos").objectStore("photos").getAll(); q.onsuccess = () => { o.result.close(); r(q.result.sort((a, b) => a.createdAt - b.createdAt).map((p) => ({ id: p.id.slice(0, 4), turns: p.settings.turns, censor: !!p.censor, review: !!p.censorReview }))); }; }; })"""


def main(p):
    browser = p.chromium.launch(channel="chrome", args=["--no-sandbox"])
    context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, has_touch=True, is_mobile=True, locale="en-US", accept_downloads=True)
    page = context.new_page()
    page.set_default_timeout(45_000)
    files, problems = [], []
    page.add_init_script("""const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...row) { if (window.storageFull) throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); return put.apply(this, row); };""")
    page.on("download", files.append)
    page.on("pageerror", lambda e: problems.append(str(e)[:300]))
    page.route("**/*", lambda route: route.continue_() if route.request.method in ("GET", "HEAD") else route.abort())
    page.goto(URL)
    print("version:", page.inner_text("#app-version") or page.evaluate("document.getElementById('app-version').textContent"))

    settled = lambda count: page.wait_for_function("(n) => { const all = [...document.querySelectorAll('#photos-grid .photo')]; return all.length === n && all.every((x) => x.dataset.state !== 'pending'); }", arg=count)
    names = sorted(str(f) for f in pictures.glob("*.jpg"))[:3]
    for n, name in enumerate(names, 1):
        page.set_input_files("#import", name)
        settled(n)
    page.click("#review")

    def show(index):
        page.locator("#photos-grid .photo").nth(index).click()
        page.wait_for_selector("#review-view:not([hidden])")
        page.wait_for_timeout(1200)

    def leave():
        page.click("#done")
        page.wait_for_selector("#gallery-view:not([hidden])")
        page.wait_for_timeout(500)

    def full(on):
        page.evaluate("(on) => { window.storageFull = on; }", on)

    def crop(storage_full):
        page.click("#mode-crop")
        page.wait_for_selector("#crop-view:not([hidden])")
        page.wait_for_timeout(800)
        page.click("#rotate")
        page.wait_for_timeout(500)
        page.wait_for_function("document.querySelector('#crop-view .stage').getAttribute('aria-busy') === 'false'")
        if storage_full:
            full(True)
            page.evaluate("document.getElementById('toast').textContent = ''")
        page.click("#crop-done")
        page.wait_for_selector("#review-view:not([hidden])")
        if storage_full:
            page.wait_for_function("document.getElementById('toast').textContent")
            page.wait_for_timeout(400)
            page.screenshot(path=str(out / "storage-full.png"))
            print("  message:", page.inner_text("#toast"))
            full(False)
        page.wait_for_timeout(1500)

    def censor():
        page.click("#mode-censor")
        page.wait_for_selector("#censor-view:not([hidden])")
        find = page.get_by_role("button", name="Detect faces").or_(page.get_by_role("button", name="Find faces")).first
        find.wait_for()
        find.click()
        page.wait_for_timeout(6000)
        page.locator("#censor-view").get_by_role("button", name="Done").click()
        page.wait_for_selector("#review-view:not([hidden])")
        page.wait_for_timeout(1500)

    def whole():
        if page.is_visible("#use-whole"):
            page.click("#use-whole")
            page.wait_for_timeout(500)
            settled(len(names))

    for index, steps in enumerate((("crop full", "censor"), ("crop", "censor"), ("censor", "crop full"))):
        show(index)
        whole()
        for step in steps:
            print(f" photo {index}: {step}")
            censor() if step == "censor" else crop(step.endswith("full"))
        leave()
    page.screenshot(path=str(out / "gallery.png"))
    print("stored:", json.dumps(page.evaluate(READ)))

    def shown(index, name):
        show(index)
        page.wait_for_timeout(3000)
        card = page.locator("#result-preview .foil-card")
        if card.count():
            card.first.screenshot(path=str(out / f"{name}-{index}.png"))
        page.screenshot(path=str(out / f"{name}-{index}-page.png"))
        leave()

    def save_all(name):
        files.clear()
        page.click("#select")
        page.click("#select-all")
        page.click("#select-save")
        page.wait_for_function("document.getElementById('many-sheet').open && !document.getElementById('many-go').disabled && document.getElementById('many-go').textContent.startsWith('Done')", timeout=600_000)
        print(f" {name}:", page.inner_text("#many-state"), "|", page.inner_text("#many-notes").replace("\n", " / "))
        for item in files:
            item.save_as(out / f"{name}-{item.suggested_filename}")
        page.click("#many-go")
        page.wait_for_timeout(500)
        order = [photo["id"] for photo in page.evaluate(READ)]
        return {order.index(f.stem[-4:]): f for f in out.glob(f"{name}-cheki-*.png")}

    wrong = 0
    for round_ in ("first", "reopened"):
        if round_ == "reopened":
            page.goto(URL)
            page.wait_for_selector("#review:not([hidden])")
            settled(len(names))
            page.click("#review")
            page.wait_for_selector("#gallery-view:not([hidden])")
        for index in range(len(names)):
            shown(index, f"{round_}-shown")
        if round_ == "reopened":
            page.evaluate("""() => new Promise((r) => { const o = indexedDB.open("cheki-camera", 1); o.onsuccess = () => { const t = o.result.transaction("photos", "readwrite"), s = t.objectStore("photos"), q = s.getAll(); q.onsuccess = () => q.result.forEach((p) => s.put({ ...p, saved: undefined })); t.oncomplete = () => { o.result.close(); r(); }; }; })""")
            page.goto(URL)
            page.wait_for_selector("#review:not([hidden])")
            settled(len(names))
            page.click("#review")
            page.wait_for_selector("#gallery-view:not([hidden])")
        saved = save_all(f"{round_}-saved")
        print(f" {round_}: {len(saved)} files")
        for index, path in sorted(saved.items()):
            screen = Image.open(out / f"{round_}-shown-{index}.png").convert("RGB")
            made = Image.open(path).convert("RGB")
            same_shape = abs(screen.width / screen.height - made.width / made.height) < 0.05
            made = made.resize(screen.size)
            box = tuple(int(v) for v in (screen.width * .06, screen.height * .06, screen.width * .94, screen.height * .94))
            difference = sum(ImageStat.Stat(ImageChops.difference(screen, made).crop(box)).mean) / 3
            good = same_shape and difference < 8
            wrong += not good
            print(f"  photo {index}: shown {screen.size}, saved difference {difference:.1f}, same shape {same_shape}: {'SAME' if good else 'NOT WHAT IS SHOWN'}")
            pair = Image.new("RGB", (screen.width * 2 + 20, screen.height), "white")
            pair.paste(screen, (0, 0))
            pair.paste(made, (screen.width + 20, 0))
            pair.save(out / f"pair-{round_}-{index}.jpg", quality=88)
    print("page errors:", problems)
    browser.close()
    return wrong


server = None if URL == sys.argv[1] else subprocess.Popen(["node", str(dist.parent / "scripts/serve.mjs")], env={"PORT": str(port), "HOST": "localhost", "PATH": __import__("os").environ["PATH"]}, stdout=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        wrong = main(p)
finally:
    if server: server.terminate()
print(f"RESULT {dist}: {wrong} saved pictures differ from what is shown")
(out / "result.txt").write_text(str(wrong))
