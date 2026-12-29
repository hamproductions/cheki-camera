"""Two windows of the app beside each other, and quick shots with a slow camera. two_windows.py <url or dist> <pictures> <out>"""
import colorsys, io, json, subprocess, sys, time
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

dist, pictures, out = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
URL = dist if dist.startswith("http") else "http://localhost:3301"
READ = """(blobs) => new Promise((r) => { const o = indexedDB.open("cheki-camera", 1); o.onsuccess = () => { const q = o.result.transaction("photos").objectStore("photos").getAll(); q.onsuccess = async () => { o.result.close(); const all = q.result.sort((a, b) => a.createdAt - b.createdAt); const list = []; for (const p of all) list.push({ id: p.id.slice(0, 4), turns: p.settings.turns, censor: !!p.censor, review: !!p.censorReview, saved: !!p.saved, original: blobs ? [...new Uint8Array(await p.original.arrayBuffer())] : null }); r(list); }; }; })"""
SECONDS_PER_COLOR = 0.5
COLORS = [tuple(int(255 * c) for c in colorsys.hsv_to_rgb(i / 12, 1, 1)) for i in range(12)]
found = {}

def camera(path):
    """A camera picture that changes its colour twice a second."""
    frames = []
    for color in COLORS:
        y, cb, cr = Image.new("RGB", (16, 16), color).convert("YCbCr").split()
        frame = b"FRAME\n" + y.tobytes()[:1] * (1280 * 960) + cb.tobytes()[:1] * (640 * 480) + cr.tobytes()[:1] * (640 * 480)
        frames.append(frame * int(20 * SECONDS_PER_COLOR))
    path.write_bytes(b"YUV4MPEG2 W1280 H960 F20:1 Ip A1:1 C420mpeg2\n" + b"".join(frames))

def hue(color):
    return colorsys.rgb_to_hsv(*(c / 255 for c in color[:3]))[0]

def two_windows(p):
    browser = p.chromium.launch(channel="chrome", args=["--no-sandbox", "--mute-audio"])
    context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, has_touch=True, is_mobile=True, locale="en-US", accept_downloads=True)
    files = []
    settled = lambda page, count: page.wait_for_function("(n) => { const all = [...document.querySelectorAll('#photos-grid .photo')]; return all.length === n && all.every((x) => x.dataset.state !== 'pending'); }", arg=count, timeout=60000)
    def window():
        page = context.new_page()
        page.set_default_timeout(30000)
        page.on("download", files.append)
        page.on("pageerror", lambda e: print("PAGE ERROR", str(e)[:200]))
        page.route("**/*", lambda route: route.continue_() if route.request.method in ("GET", "HEAD") else route.abort())
        page.goto(URL)
        page.wait_for_timeout(1500)
        print("version", page.evaluate("document.getElementById('app-version').textContent"))
        return page
    names = sorted(str(f) for f in pictures.glob("*.jpg"))
    one = window()
    one.set_input_files("#import", names)
    settled(one, len(names))
    one.click("#review")
    two = window()
    settled(two, len(names))
    two.click("#review")

    one.bring_to_front()
    for n in reversed(range(len(names))):
        one.locator("#photos-grid .photo").nth(n).click()
        one.wait_for_selector("#review-view:not([hidden])")
        one.wait_for_timeout(500)
        if one.is_visible("#use-whole"):
            one.click("#use-whole")
            one.wait_for_timeout(300)
            settled(one, len(names))
        if n:
            one.click("#done")
            one.wait_for_selector("#gallery-view:not([hidden])")
            one.wait_for_timeout(300)
    one.click("#mode-censor")
    find = one.get_by_role("button", name="Find faces").first
    find.click()
    one.wait_for_timeout(5000)
    one.locator("#censor-view").get_by_role("button", name="Done").click()
    one.wait_for_selector("#review-view:not([hidden])")
    one.wait_for_timeout(800)
    found["hidden in window 1"] = one.evaluate(READ, False)[0]["censor"]
    two.bring_to_front()
    two.wait_for_timeout(1000)
    two.locator("#photos-grid .photo").first.click()
    two.wait_for_selector("#review-view:not([hidden])")
    two.wait_for_timeout(1500)
    two.screenshot(path=out / "window-2.png")
    two.click("#mode-crop")
    two.wait_for_selector("#crop-view:not([hidden])")
    two.wait_for_timeout(500)
    two.click("#rotate")
    two.wait_for_timeout(500)
    two.click("#crop-done")
    two.wait_for_timeout(2500)
    stored = two.evaluate(READ, False)[0]
    found["turned in window 2, stored"] = {key: stored[key] for key in ("turns", "censor", "review")}
    two.click("#done")
    two.wait_for_timeout(500)

    one.bring_to_front()
    one.click("#done")
    one.wait_for_timeout(500)
    one.click("#select")
    one.click("#select-all")
    one.click("#select-save")
    one.wait_for_timeout(300)
    third = window()
    third.wait_for_function("document.querySelectorAll('#photos-grid .photo').length > 0")
    told = False
    for _ in range(12):
        told = told or third.evaluate("!document.getElementById('saving-banner').hidden && document.getElementById('saving-text').textContent")
        if told: break
        third.wait_for_timeout(250)
    found["a window opened while window 1 saves says"] = told
    if told:
        third.screenshot(path=out / "interrupted.png")
        third.click("#review")
        third.click("#saving-continue")
    done = "document.getElementById('many-go').textContent.startsWith('Done')"
    one.wait_for_function(done, timeout=120000)
    if told: third.wait_for_function(done, timeout=120000)
    one.wait_for_timeout(1000)
    print("  sheet:", one.inner_text("#many-state"), one.inner_text("#many-notes").replace("\n", " "))
    found["files handed over"] = f"{len(files)} for {len(names)} photos, one of them waits for a check"
    browser.close()

def quick_shots(p):
    path = Path("/tmp/colors.y4m")
    camera(path)
    browser = p.chromium.launch(channel="chrome", args=["--no-sandbox", "--mute-audio", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", f"--use-file-for-fake-video-capture={path}"])
    context = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, has_touch=True, is_mobile=True, locale="en-US", permissions=["camera"])
    page = context.new_page()
    page.set_default_timeout(30000)
    page.add_init_script("""if (window.ImageCapture) { const take = ImageCapture.prototype.takePhoto; ImageCapture.prototype.takePhoto = async function (settings) { const photo = await take.call(this, settings); await new Promise((r) => setTimeout(r, 900)); return photo; }; }""")
    page.on("console", lambda message: "[shot]" in message.text and print("  ", message.text[:170]))
    page.goto(URL)
    page.wait_for_function("document.querySelector('#video')?.videoWidth > 0 && !document.querySelector('#shutter').disabled")
    page.wait_for_timeout(1500)
    seen = page.evaluate("""async () => {
      const video = document.querySelector('#video'), canvas = new OffscreenCanvas(1, 1), context = canvas.getContext('2d'), seen = [];
      for (let i = 0; i < 4; i++) {
        context.drawImage(video, 0, 0, 1, 1);
        seen.push([...context.getImageData(0, 0, 1, 1).data]);
        document.querySelector('#shutter').click();
        await new Promise((r) => setTimeout(r, 700));
      }
      return seen;
    }""")
    page.wait_for_timeout(6000)
    stored = page.evaluate(READ, True)
    right = 0
    for tapped, photo in zip(seen, stored):
        picture = Image.open(io.BytesIO(bytes(photo["original"]))).convert("RGB")
        color = picture.resize((1, 1)).getpixel((0, 0))
        apart = abs(hue(tapped) - hue(color)); apart = min(apart, 1 - apart)
        right += apart < 0.05
        print(f"  tapped hue {hue(tapped):.2f}, stored {hue(color):.2f}, {picture.size}")
    found["quick shots that show what was tapped"] = f"{right} of {len(seen)}, stored {len(stored)}"
    browser.close()

server = None if URL == dist else subprocess.Popen(["node", "scripts/serve.mjs"], env={"PORT": "3301", "HOST": "localhost", "PATH": __import__("os").environ["PATH"]}, stdout=subprocess.DEVNULL)
time.sleep(1.5)
try:
    with sync_playwright() as p:
        for step in (two_windows, quick_shots):
            try: step(p)
            except Exception as error: print("STEP FAILED", step.__name__, str(error)[:600])
finally:
    if server: server.terminate()
for key, value in found.items(): print(key, ":", value)
