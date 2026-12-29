/**
 * Does every tap answer at once while many photos are in work? Phone size, touch, a slowed processor, made-up photos.
 *
 *   PLAYWRIGHT=<folder of playwright-core> node tools/taps/run.mjs <url> [--engine chromium|webkit] [--photos 23] [--slow 4] [--out <folder>]
 *
 * Fails when a tap shows nothing within 100 ms or the page can't answer for more than 200 ms. The taps come at their own
 * time and at places learned before, never after asking the page whether it is ready, or they would miss every block.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pictures } from "./pictures.mjs";
import { allPages, pageProcesses } from "./processes.mjs";

const here = dirname(fileURLToPath(import.meta.url)), [url, ...rest] = process.argv.slice(2);
const option = (name, fallback) => { const at = rest.indexOf(`--${name}`); return at < 0 ? fallback : rest[at + 1]; };
const engine = option("engine", "chromium"), count = Number(option("photos", 23)), slow = Number(option("slow", 4)), out = option("out", join(tmpdir(), "cheki-taps"));
const ANSWER_MS = 100, BLOCK_MS = 200, GIVE_UP_MS = Number(option("patience", 25_000));
const { [engine]: browserType, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright-core");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
mkdirSync(out, { recursive: true });

const others = new Set(allPages());
const browser = await browserType.launch({ args: engine === "chromium" ? ["--no-sandbox", "--mute-audio", "--use-mock-keychain", "--password-store=basic"] : [], ...(process.env.CHROME && engine === "chromium" && { executablePath: process.env.CHROME }) });
const drawn = await pictures(browser, option("pictures", join(tmpdir(), "cheki-taps-photos")), Math.max(2, count)), files = drawn.slice(0, count);
const context = await browser.newContext({ ...devices[engine === "webkit" ? "iPhone 15" : "Pixel 7"], locale: "en-US", acceptDownloads: true });
const page = await context.newPage(), errors = [], touches = engine === "chromium" ? await context.newCDPSession(page) : null;
page.setDefaultTimeout(180_000);
page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
page.on("crash", () => errors.push("PAGE CRASHED"));
await page.addInitScript(readFileSync(join(here, "recorder.js"), "utf8"));
if (rest.includes("--calls")) await page.addInitScript(readFileSync(join(here, "calls.js"), "utf8"));
await page.addInitScript(() => { navigator.canShare = () => true; navigator.share = async () => {}; });
/** Fingers made up inside the page can't be captured. */
await page.addInitScript(() => { const capture = Element.prototype.setPointerCapture; Element.prototype.setPointerCapture = function (id) { if (id !== 77) capture.call(this, id); }; });
await page.goto(url);
await page.waitForFunction(() => crossOriginIsolated && document.readyState === "complete");
await sleep(4000);

const own = new Set(allPages().filter((pid) => !others.has(pid)));

/** Where things are, learned on finished photos. */
const places = {};
const learn = async (...selectors) => { for (const selector of selectors) { const box = await page.locator(selector).first().boundingBox(); if (box) places[selector] = { x: box.x + box.width / 2, y: box.y + box.height / 2, box }; } };
const go = async (selector) => { await page.locator(selector).first().tap(); await sleep(500); };
const ready = (n) => page.waitForFunction((want) => document.querySelectorAll("#photos-grid .photo[data-state=ready], #photos-grid .photo[data-state=corners]").length >= want, n);
await page.setInputFiles("#import", [drawn[1], drawn[1]]);
await page.waitForSelector("#photos-grid .photo", { state: "attached" });
await sleep(500);
/** Versions before 0.11 stay on the camera page after an import. */
const inGallery = () => page.evaluate(() => !document.querySelector("#gallery-view").hidden);
if (!await inGallery()) { await learn("#review"); await go("#review"); }
await ready(2);
await learn("#photos-grid .photo", "[data-tab=camera]", "[data-tab=gallery]", "#gallery-settings");
await go("#photos-grid .photo");
await page.waitForSelector("#result-preview .foil-card");
await learn("#hero", "#strip", "#done", "#mode-crop", "#mode-censor", "#mode-more", "#mode-save", "#compare-viewer");
await go("#mode-crop");
await page.waitForSelector("#quad-overlay:not([hidden])");
await sleep(600);
await learn("#crop-done", "#crop-cancel", "#rotate", "#crop-type", "#photoOnly", "#quad-overlay .handle");
await go("#crop-type");
await learn("#cheki-options [data-size=square]", "#cheki-options [data-size=mini]", "#format-cheki");
await page.keyboard.press("Escape"); await sleep(500);
await go("#rotate");
await go("#crop-done");
await page.waitForFunction(() => !document.querySelector("#mode-ink").disabled && !document.querySelector("#mode-censor").disabled);
await go("#mode-more");
await learn("#mode-enhance", "#mode-ink");
await go("#mode-enhance");
await learn("#beauty", "#enhance-cancel", "#enhance-done");
await go("#enhance-cancel");
await go("#mode-more"); await go("#mode-ink");
await learn("#signature-discard", "#signature-find", "#signature-erase");
await go("#signature-discard");
await go("#mode-save");
await learn("#export-png", "#save-sheet [data-close]");
await go("#save-sheet [data-close]");
await go("#mode-censor");
await page.waitForSelector("#censor-view canvas"); await sleep(400);
places["censor cancel"] = await page.locator("#censor-view .appbar-start button").first().boundingBox().then((box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }));
await page.locator("#censor-view .appbar-start button").first().tap(); await sleep(500);
await go("#done");
/** Before anything is slowed down, since the fault this looks for passes within a second. */
const afterSwipe = [];
if (touches) for (const gap of [150, 400, 700]) {
  await go("#photos-grid .photo");
  await swipe(-1);
  await sleep(gap);
  await page.touchscreen.tap(places["#mode-crop"].x, places["#mode-crop"].y);
  await sleep(900);
  const opened = await page.evaluate(() => !document.querySelector("#crop-view").hidden);
  afterSwipe.push(opened);
  if (opened) await go("#crop-cancel");
  await go("#done");
}
if (afterSwipe.length) console.log(`taps right after a swipe that counted: ${afterSwipe.filter(Boolean).length} of ${afterSwipe.length}`);
await go("[data-tab=camera]");

/** The same sum every time, the best of three: how much slower the page really runs, whatever else this computer does. */
const fixedSum = async () => {
  const tries = [];
  for (let i = 0; i < 3; i++) tries.push(await page.evaluate(() => { const t = performance.now(); let x = 0; for (let i = 0; i < 2e7; i++) x = (x * 31 + i) % 1000003; return performance.now() - t + x * 0; }));
  return Math.min(...tries);
};
const unslowed = await fixedSum();
const brake = slow > 1 ? spawn(process.execPath, [join(here, "slow.mjs"), String(slow), ...own], { stdio: "inherit" }) : null;
await sleep(1200);
const calibration = await fixedSum();
await sleep(1000);
await page.evaluate(() => { const { blocks, seen, frames } = window.__taps; blocks.length = frames.length = 0; seen.splice(0, seen.length - 1); });
const profiler = engine === "chromium" && rest.includes("--profile") ? await context.newCDPSession(page) : null;
await profiler?.send("Profiler.enable").then(() => profiler.send("Profiler.setSamplingInterval", { interval: 500 })).then(() => profiler.send("Profiler.start"));

const taps = [], waits = [], show = ({ name, first, full }) => console.log(name.padEnd(34), (first === null ? "nothing" : `${first} ms`).padStart(12), (full === null ? "never" : `${full} ms`).padStart(10));
console.log("tap".padEnd(34), "first change".padStart(12), "as asked".padStart(10));
const states = () => page.evaluate(() => window.__taps.seen);
/** Taps and looks, afterwards, when the page first showed something new and when it showed what was asked for. */
async function tap(name, place, want = () => true, { act, wait = 350 } = {}) {
  if (!act && !place) throw new Error(`Nothing learned for "${name}"`);
  let at = Date.now();
  const released = await (act ? act() : page.touchscreen.tap(place.x, place.y));
  /** A swipe is answered when the finger leaves, not when it lands. */
  if (typeof released === "number") at = released;
  let first = null, full = null;
  while (Date.now() - at < GIVE_UP_MS) {
    const seen = await states(), before = seen.filter(([time]) => time <= at).at(-1)?.[1] ?? seen[0][1], after = seen.filter(([time]) => time > at);
    const answers = (keys) => after.find(([, state]) => keys(state, before));
    first ??= answers((state, was) => ANSWERS.some((key) => state[key] !== was[key]))?.[0] ?? null;
    full ??= answers(want)?.[0] ?? null;
    if (full !== null) { first ??= full; break; }
    await sleep(40);
  }
  taps.push({ name, at, first: first && Math.round(first - at), full: full && Math.round(full - at) });
  show(taps.at(-1));
  if (full === null) console.log("  shown instead:", JSON.stringify(Object.fromEntries(Object.entries((await states()).at(-1)[1]).filter(([, value]) => value))));
  await sleep(wait);
}
/** How long after its last change a photo shows something that has to be made first. Not a tap, so it counts nowhere. */
async function appears(name, there) {
  const from = taps.at(-1).at, limit = Date.now() + 4 * GIVE_UP_MS, open = taps.find(({ name }) => name === "open a waiting photo").at;
  let seen = await states();
  while (!there(seen.at(-1)[1]) && Date.now() < limit) { await sleep(100); seen = await states(); }
  const since = seen.findLastIndex(([, state]) => !there(state)) + 1, at = seen[since]?.[0] ?? null;
  const seconds = at && Math.round(Math.max(0, at - from) / 100) / 10;
  waits.push({ name, seconds, sinceOpened: at && Math.round((at - open) / 100) / 10 });
  console.log(`${name}: ${at === null ? "never" : `${seconds} s after the last change, ${waits.at(-1).sinceOpened} s after it was opened`}`);
  await sleep(300);
}

/**
 * A quick swipe over the photo. In Chrome it comes from outside like a finger's, because on Android Chrome swallows the
 * next taps when the page doesn't take the swipe for itself. Playwright can't do that in Safari's engine.
 */
async function swipe(direction) {
  if (!touches) return madeUpSwipe(direction);
  const { x, y } = places["#hero"], send = (type, by) => touches.send("Input.dispatchTouchEvent", { type, touchPoints: by === undefined ? [] : [{ x: x + direction * by, y }] }), sent = [send("touchStart", -60)];
  for (const by of [-20, 30, 70]) { await sleep(16); sent.push(send("touchMove", by)); }
  await sleep(16);
  const released = Date.now();
  sent.push(send("touchEnd"));
  await Promise.all(sent);
  return released;
}
const madeUpSwipe = (direction) => page.evaluate(({ steps, y }) => {
  const send = (type, clientX) => document.elementFromPoint(clientX, y)?.dispatchEvent(new PointerEvent(type, { clientX, clientY: y, pointerId: 77, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1 }));
  send("pointerdown", steps[0]);
  for (const step of steps.slice(1)) send("pointermove", step);
  send("pointerup", steps.at(-1));
}, { steps: [-60, -20, 30, 70].map((by) => places["#hero"].x + direction * by), y: places["#hero"].y });
/** Finds a photo in the gallery that still waits, or else the last one in view, then lets the page go its own way again before the tap. */
async function waiting() {
  const spot = await page.evaluate(() => {
    const inView = (selector) => [...document.querySelectorAll(selector)].map((tile) => tile.getBoundingClientRect()).filter(({ top, bottom }) => top > 80 && bottom < innerHeight - 100);
    const boxes = inView("#photos-grid .photo[data-state=pending]"), box = boxes[boxes.length >> 1] ?? inView("#photos-grid .photo").at(-1);
    return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await sleep(300 + 40 * taps.length % 400);
  return spot;
}
const STRIP_STEP = 56;
/** What counts as an answer. The progress of other photos does not. */
const ANSWERS = ["screen", "sheet", "counter", "hero", "print", "source", "corners", "turns", "type", "only", "beauty", "before", "save", "line", "ink", "censor", "toast"];
const is = (key, value) => (state) => state[key] === value, changed = (key) => (state, was) => state[key] !== was[key];

const begun = Date.now(), weights = [], weigh = () => weights.push(Math.round(Math.max(...pageProcesses(process.pid, own).map(({ megabytes }) => megabytes))));
weigh();
const scale = setInterval(weigh, 1500);
await tap(`choose ${count} photos`, null, (state) => Number(state.badge) > 1, { act: () => page.setInputFiles("#import", files) });
/** Before the app hears of the files the browser hands them over, which is nothing the app could answer to. */
const chosen = await page.evaluate(() => window.__taps.chosen), choosing = taps[0];
for (const key of ["first", "full"]) if (choosing[key] !== null) choosing[key] = Math.max(0, Math.round(choosing[key] - (chosen - choosing.at)));
console.log(`  counted from the moment the app got them: ${choosing.first} ms`);
if (places["#review"]) await tap("open the gallery", places["#review"], is("screen", "gallery-view"));
const last = Math.min(count + 1, 11);
await page.waitForFunction((n) => document.querySelectorAll("#photos-grid li").length > n, last, { timeout: 120_000 });
const allThere = Date.now() - begun;
await tap("open a waiting photo", await waiting(), (state) => state.screen === "review-view" && !!state.hero);
const other = (state, was) => state.counter !== was.counter && !!state.hero;
for (let i = 0; i < Math.min(3, last); i++) await tap("swipe to the previous photo", null, other, { act: () => swipe(1), wait: 120 });
for (let i = 0; i < Math.min(3, last); i++) await tap("swipe to the next photo", null, other, { act: () => swipe(-1), wait: i < 2 ? 120 : 250 });
if (count > 12) for (const side of [-1, 1]) await tap("tap a neighbour in the strip", { x: places["#strip"].x + side * STRIP_STEP, y: places["#strip"].y }, other);
await tap("crop", places["#mode-crop"], (state) => state.screen === "crop-view" && !!state.source);
await tap("rotate", places["#rotate"], changed("turns"));
await tap("rotate again", places["#rotate"], changed("turns"));
await tap("print type", places["#crop-type"], is("sheet", "type-sheet"));
await tap("choose square", places["#cheki-options [data-size=square]"], (state) => /square/i.test(state.type));
await tap("print type again", places["#crop-type"], is("sheet", "type-sheet"));
await tap("choose mini", places["#cheki-options [data-size=mini]"], (state) => /mini/i.test(state.type));
await appears("the corners of this photo", (state) => !!state.corners);
await tap("move a corner", null, changed("corners"), { act: async () => {
  const { x, y } = places["#quad-overlay .handle"];
  await page.touchscreen.tap(x, y);
  await page.evaluate(() => { document.querySelector("#quad-overlay .handle").focus(); });
  await page.keyboard.press("ArrowRight");
} });
await tap("photo only", places["#photoOnly"], changed("only"));
await tap("crop done", places["#crop-done"], (state) => state.screen === "review-view" && !!state.hero);
await tap("more", places["#mode-more"], is("sheet", "more-sheet"));
await tap("enhance", places["#mode-enhance"], is("screen", "enhance-view"));
await tap("smooth skin", places["#beauty"], changed("beauty"));
await tap("enhance done", places["#enhance-done"], is("screen", "review-view"));
await appears("the print of this photo", (state) => state.print && !state.working);
await tap("more again", places["#mode-more"], is("sheet", "more-sheet"));
await tap("signature", places["#mode-ink"], is("screen", "signature-view"));
await tap("signature erase", places["#signature-erase"], changed("ink"));
await tap("signature cancel", places["#signature-discard"], is("screen", "review-view"));
await tap("censor", places["#mode-censor"], (state) => state.censor.endsWith("true"));
await tap("censor cancel", places["censor cancel"], is("screen", "review-view"));
await tap("save", places["#mode-save"], is("sheet", "save-sheet"));
await tap("save photo", places["#export-png"], (state, was) => state.save !== was.save || state.toast !== was.toast);
await tap("close save", places["#save-sheet [data-close]"], is("sheet", ""));
await tap("back to the gallery", places["#done"], is("screen", "gallery-view"));
await tap("open another photo", await waiting(), (state) => state.screen === "review-view" && !!state.hero);
await tap("save at once", places["#mode-save"], is("sheet", "save-sheet"));
await tap("close save again", places["#save-sheet [data-close]"], is("sheet", ""));
await tap("back to the gallery again", places["#done"], is("screen", "gallery-view"));
await tap("settings", places["#gallery-settings"], is("screen", "settings-view"));
const ended = Date.now();
await page.screenshot({ path: join(out, `${engine}-${count}.png`) }).catch(() => {});
brake?.kill("SIGTERM");
const { blocks, frames } = await page.evaluate(() => ({ blocks: window.__taps.blocks, frames: window.__taps.frames }));
const readyNow = await page.evaluate(() => document.querySelectorAll("#photos-grid .photo[data-state=ready]").length);
clearInterval(scale);
if (profiler) writeFileSync(join(out, `${engine}-${count}-${slow}.cpuprofile`), JSON.stringify((await profiler.send("Profiler.stop")).profile));

const nearest = (time) => taps.filter(({ at }) => at <= time + 50).at(-1)?.name ?? "choosing";
const long = blocks.map(([at, ms]) => [Math.max(at, chosen), ms - Math.max(0, chosen - at)]).filter(([, ms]) => ms > 50).map(([at, ms]) => ({ ms: Math.round(ms), during: nearest(at), second: Math.round((at - begun) / 100) / 10 })).sort((a, b) => b.ms - a.ms);
const slowTaps = taps.filter(({ first }) => first === null || first > ANSWER_MS), never = taps.filter(({ full }) => full === null);
const report = { afterSwipe, waits, seen: (await states()).map(([time, state]) => [Math.round(time - begun), state]), url, engine, photos: count, slow, slower: Math.round(calibration / unslowed * 10) / 10, seconds: Math.round((ended - begun) / 1000), allThere, readyNow, taps, blocks: long.slice(0, 40), blocked: Math.round(long.reduce((sum, { ms }) => sum + ms, 0)), frames: frames.sort((a, b) => b[1] - a[1]).slice(0, 25), errors, megabytes: weights };
writeFileSync(join(out, `${engine}-${count}-${slow}.json`), JSON.stringify(report, null, 1));
console.log(`${engine}, ${count} photos, ${slow} times slower, ${report.seconds} s of tapping, ${readyNow} photos ready at the end; a fixed sum took ${report.slower} times as long (${Math.round(calibration)} ms)`);
console.log(`taps without an answer within ${ANSWER_MS} ms: ${slowTaps.length} of ${taps.length}; never done: ${never.length}; all tiles there after ${(allThere / 1000).toFixed(1)} s`);
console.log(`blocks over ${BLOCK_MS} ms: ${long.filter(({ ms }) => ms > BLOCK_MS).length}, longest ${long[0]?.ms ?? 0} ms, together ${(report.blocked / 1000).toFixed(1)} s`);
for (const { ms, during, second } of long.slice(0, 10)) console.log(`  ${String(ms).padStart(6)} ms  after "${during}" (second ${second})`);
for (const [at, ms, name, stack] of (await page.evaluate(() => window.__calls ?? [])).filter(([at]) => at > begun)) console.log(`  call ${ms} ms  ${name}  (second ${((at - begun) / 1000).toFixed(1)}) ${stack}`);
console.log(`memory of the page: ${weights[0]} MB before, at most ${Math.max(...weights)} MB`);
if (errors.length) console.log("errors", errors);
await browser.close();
process.exit(afterSwipe.includes(false) || slowTaps.length || (long[0]?.ms ?? 0) > BLOCK_MS || errors.length ? 1 : 0);
