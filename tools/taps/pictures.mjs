/** Made-up phone photos of drawn prints on a table, 12 and 24 megapixels in turn, so that the test needs no real picture. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SIZES = [[3024, 4032], [4284, 5712]];

/** Runs in the page: one photo as a JPEG in base64. */
function draw([index, width, height]) {
  let state = 7919 * (index + 1);
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647, between = (low, high) => low + (high - low) * random();
  const canvas = new OffscreenCanvas(width, height), c = canvas.getContext("2d"), k = width / 3024;
  const tables = [["#8a6a4c", "#7b5c40"], ["#5b6470", "#525a66"], ["#b9ae9c", "#aca08e"], ["#39424e", "#333b46"]][index % 4];
  for (let x = 0; x < width; x += 90 * k) { c.fillStyle = tables[Math.round(random())]; c.fillRect(x, 0, 90 * k + 1, height); }
  const print = (x, y, wide, turn) => {
    const mm = wide / 54;
    c.save();
    c.translate(x, y);
    c.rotate(turn);
    c.translate(-27 * mm, -43 * mm);
    c.shadowColor = "#0009"; c.shadowBlur = 30 * k; c.shadowOffsetX = 10 * k; c.shadowOffsetY = 14 * k;
    c.fillStyle = "#f6f7f3";
    c.beginPath(); c.roundRect(0, 0, 54 * mm, 86 * mm, mm); c.fill();
    c.shadowColor = "transparent";
    c.beginPath(); c.rect(4 * mm, 7.4 * mm, 46 * mm, 62 * mm); c.save(); c.clip();
    const sky = c.createLinearGradient(0, 7 * mm, 0, 70 * mm), hue = between(0, 360);
    sky.addColorStop(0, `hsl(${hue} 60% 72%)`); sky.addColorStop(1, `hsl(${hue + 70} 55% 34%)`);
    c.fillStyle = sky; c.fillRect(0, 0, 60 * mm, 80 * mm);
    for (let i = 0; i < 14; i++) { c.fillStyle = `hsl(${between(0, 360)} 70% ${between(35, 80)}% / .5)`; c.beginPath(); c.arc(between(4, 50) * mm, between(8, 60) * mm, between(1, 6) * mm, 0, 7); c.fill(); }
    c.fillStyle = "#3b2b28"; c.beginPath(); c.ellipse(27 * mm, 36 * mm, 12 * mm, 15 * mm, 0, 0, 7); c.fill();
    c.fillStyle = "#efc9ad"; c.beginPath(); c.ellipse(27 * mm, 39 * mm, 9 * mm, 11 * mm, 0, 0, 7); c.fill();
    c.fillRect(23 * mm, 47 * mm, 8 * mm, 9 * mm);
    c.fillStyle = `hsl(${hue + 180} 60% 45%)`; c.beginPath(); c.ellipse(27 * mm, 72 * mm, 20 * mm, 17 * mm, 0, 0, 7); c.fill();
    c.fillStyle = "#2a1d1b"; for (const side of [-1, 1]) { c.beginPath(); c.ellipse((27 + side * 3.6) * mm, 38 * mm, 1.1 * mm, 1.4 * mm, 0, 0, 7); c.fill(); }
    c.strokeStyle = "#b0524e"; c.lineWidth = .8 * mm; c.beginPath(); c.arc(27 * mm, 42 * mm, 3 * mm, .4, 2.7); c.stroke();
    c.restore();
    if (index % 2) {
      c.strokeStyle = ["#e0418c", "#2f5fd0", "#111", "#c79a3a"][index % 4]; c.lineWidth = .9 * mm; c.lineCap = c.lineJoin = "round"; c.beginPath();
      for (let i = 0; i <= 90; i++) c.lineTo((9 + i * .38 + 2.4 * Math.sin(i * .55)) * mm, (62 + 6 * Math.cos(i * .55) + 3 * Math.sin(i * .13)) * mm);
      c.stroke();
    }
    c.restore();
  };
  if (index % 6 === 5) { print(width * .28, height * .34, width * .42, between(-.12, .12)); print(width * .73, height * .66, width * .42, between(-.12, .12)); }
  else print(width * between(.46, .54), height * between(.47, .53), width * between(.55, .74), between(-.2, .2));
  const grain = new OffscreenCanvas(512, 512), g = grain.getContext("2d"), noise = g.createImageData(512, 512);
  for (let i = 0; i < noise.data.length; i += 4) { const v = 128 + (random() + random() - 1) * 46; noise.data[i] = v + random() * 8; noise.data[i + 1] = v; noise.data[i + 2] = v + random() * 8; noise.data[i + 3] = 26; }
  g.putImageData(noise, 0, 0);
  c.fillStyle = c.createPattern(grain, "repeat"); c.fillRect(0, 0, width, height);
  return canvas.convertToBlob({ type: "image/jpeg", quality: .94 }).then((blob) => new Promise((done) => { const reader = new FileReader(); reader.onload = () => done(reader.result.split(",")[1]); reader.readAsDataURL(blob); }));
}

/** Paths of `count` photos in `folder`, drawn once and kept. */
export async function pictures(browser, folder, count) {
  mkdirSync(folder, { recursive: true });
  const paths = Array.from({ length: count }, (_, i) => join(folder, `photo-${String(i).padStart(2, "0")}-${i % 2 ? 24 : 12}mp.jpg`));
  if (paths.every((path) => existsSync(path))) return paths;
  const page = await browser.newPage();
  await page.goto("about:blank");
  for (const [i, path] of paths.entries()) if (!existsSync(path)) writeFileSync(path, Buffer.from(await page.evaluate(draw, [i, ...SIZES[i % 2]]), "base64"));
  await page.close();
  return paths;
}
