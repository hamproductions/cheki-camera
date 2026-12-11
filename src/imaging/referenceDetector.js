import { frameSupport } from "./frameSupport";
import { houghQuads } from "./openCvLines";
const vu = { mini: { id: "mini", name: "instax mini", totalWidthMm: 54, totalHeightMm: 86, photoWidthMm: 46, photoHeightMm: 62, offsetTopMm: 8, offsetBottomMm: 16, offsetSideMm: 4, cornerRadiusMm: 4, outputWidthPx: 1080, outputHeightPx: 1720 }, square: { id: "square", name: "instax SQUARE", totalWidthMm: 72, totalHeightMm: 86, photoWidthMm: 62, photoHeightMm: 62, offsetTopMm: 8, offsetBottomMm: 16, offsetSideMm: 5, cornerRadiusMm: 4, outputWidthPx: 1440, outputHeightPx: 1720 }, wide: { id: "wide", name: "instax WIDE", totalWidthMm: 108, totalHeightMm: 86, photoWidthMm: 99, photoHeightMm: 62, offsetTopMm: 8, offsetBottomMm: 16, offsetSideMm: 4.5, cornerRadiusMm: 4, outputWidthPx: 2160, outputHeightPx: 1720 } };
function Jg(e, t, n) { const r = Math.min(1, n / Math.max(e, t)); return { w: Math.max(1, Math.round(e * r)), h: Math.max(1, Math.round(t * r)) }; }
function Gl(e) { const t = e.reduce((i, a) => i + a.x, 0) / 4, n = e.reduce((i, a) => i + a.y, 0) / 4, r = [...e].sort((i, a) => Math.atan2(i.y - n, i.x - t) - Math.atan2(a.y - n, a.x - t)); let o = 0, s = 1 / 0; return r.forEach((i, a) => { if (i.x + i.y < s) {
    s = i.x + i.y; o = a;
} }), [r[o % 4], r[(o + 1) % 4], r[(o + 2) % 4], r[(o + 3) % 4]]; }
function Hf(e, t) { const n = vu[e], r = t === "left" || t === "right"; let o = n.offsetSideMm, s = n.offsetSideMm, i = n.offsetSideMm, a = n.offsetSideMm; return t === "bottom" ? (o = n.offsetTopMm, s = n.offsetBottomMm) : t === "top" ? (o = n.offsetBottomMm, s = n.offsetTopMm) : t === "right" ? (i = n.offsetTopMm, a = n.offsetBottomMm) : (i = n.offsetBottomMm, a = n.offsetTopMm), { top: o, bottom: s, left: i, right: a, innerWmm: r ? n.photoHeightMm : n.photoWidthMm, innerHmm: r ? n.photoWidthMm : n.photoHeightMm }; }
function xh(e, t, n) { const r = Hf(t, n), o = r.left / r.innerWmm, s = r.right / r.innerWmm, i = r.top / r.innerHmm, a = r.bottom / r.innerHmm, l = { x: e[1].x - e[0].x, y: e[1].y - e[0].y }, u = { x: e[2].x - e[3].x, y: e[2].y - e[3].y }, c = { x: e[3].x - e[0].x, y: e[3].y - e[0].y }, f = { x: e[2].x - e[1].x, y: e[2].y - e[1].y }, d = p => ({ x: Math.max(.01, Math.min(.99, p.x)), y: Math.max(.01, Math.min(.99, p.y)) }); return [d({ x: e[0].x - l.x * o - c.x * i, y: e[0].y - l.y * o - c.y * i }), d({ x: e[1].x + l.x * s - f.x * i, y: e[1].y + l.y * s - f.y * i }), d({ x: e[2].x + u.x * s + f.x * a, y: e[2].y + u.y * s + f.y * a }), d({ x: e[3].x - u.x * o + c.x * a, y: e[3].y - u.y * o + c.y * a })]; }
function bc(e) {
    let t = 0;
    for (let n = 0; n < 4; n++) {
        const r = e[(n + 3) % 4], o = e[n], s = e[(n + 1) % 4], i = { x: r.x - o.x, y: r.y - o.y }, a = { x: s.x - o.x, y: s.y - o.y }, l = (i.x * a.x + i.y * a.y) / (Math.hypot(i.x, i.y) * Math.hypot(a.x, a.y) || 1);
        t = Math.max(t, Math.abs(Math.acos(Math.max(-1, Math.min(1, l))) * 180 / Math.PI - 90));
    }
    return t;
}
function bw(e) {
    let t = 0;
    for (let n = 0; n < 4; n++) {
        const r = e[n], o = e[(n + 1) % 4];
        t += r.x * o.y - o.x * r.y;
    }
    return Math.abs(t) / 2;
}
const Tw = 800, Aw = .06, gt = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function Rw(e, t, n, r, debug) {
    const { w: o, h: s } = Jg(t.width, t.height, Tw), i = document.createElement("canvas");
    i.width = o;
    i.height = s;
    const a = i.getContext("2d", { willReadFrequently: !0 });
    a.drawImage(t, 0, 0, o, s);
    const l = a.getImageData(0, 0, o, s), u = l.data, c = new Uint8Array(o * s), f = new Uint8Array(o * s), d = new Uint32Array(256);
    for (let x = 0; x < o * s; x++) {
        const _ = u[x * 4], M = u[x * 4 + 1], S = u[x * 4 + 2], A = Math.max(_, M, S), N = Math.min(_, M, S);
        c[x] = A;
        f[x] = A ? Math.round((A - N) * 255 / A) : 0;
        d[A]++;
    }
    let p = 0;
    for (let x = 255; x >= 0 && (p += d[x], !(p >= o * s * .5)); x--)
        ;
    const y = 110, v = 70, w = new Uint8Array(o * s);
    for (let x = 0; x < o * s; x++)
        w[x] = c[x] >= y && f[x] <= v ? 255 : 0;
    const h = [], m = x => (h.push(x), x);
    try {
        const x = m(e.matFromImageData(l)), _ = m(new e.Mat);
        e.cvtColor(x, _, e.COLOR_RGBA2GRAY);
        const M = m(new e.Mat);
        e.GaussianBlur(_, M, new e.Size(5, 5), 0);
        const S = Uint8Array.from(M.data).sort(), A = S[S.length >> 1], N = m(new e.Mat);
        e.Canny(M, N, Math.max(10, .66 * A * .6), Math.max(30, 1.33 * A * .6), 3, !0);
        const B = m(e.getStructuringElement(e.MORPH_RECT, new e.Size(3, 3))), W = m(new e.Mat);
        e.dilate(N, W, B);
        const L = m(new e.Mat), k = m(new e.Mat);
        e.Sobel(M, L, e.CV_32F, 1, 0, 3);
        e.Sobel(M, k, e.CV_32F, 0, 1, 3);
        const E = L.data32F, F = k.data32F, U = m(new e.Mat(s, o, e.CV_8UC1));
        U.data.set(w);
        const $ = m(e.getStructuringElement(e.MORPH_RECT, new e.Size(7, 7))), G = m(new e.Mat);
        e.morphologyEx(U, G, e.MORPH_CLOSE, $);
        e.morphologyEx(G, G, e.MORPH_OPEN, $);
        const b = [], O = o * s * .005, X = (ee, j) => {
            const ie = m(new e.MatVector), Ze = m(new e.Mat);
            e.findContours(ee, ie, Ze, j, e.CHAIN_APPROX_SIMPLE);
            const je = [];
            for (let ht = 0; ht < ie.size(); ht++) {
                const contour = ie.get(ht);
                const et = e.contourArea(contour);
                contour.delete();
                if (et >= O) {
                    je.push({ i: ht, a: et });
                }
            }
            je.sort((ht, et) => et.a - ht.a);
            for (const { i: ht } of je.slice(0, 120)) {
                const et = ie.get(ht), kn = new e.Mat;
                e.convexHull(et, kn, !1, !0);
                for (const Ie of [et, kn]) {
                    const Be = e.arcLength(Ie, !0);
                    for (const it of [.02, .03, .04, .05]) {
                        const at = new e.Mat;
                        if (e.approxPolyDP(Ie, at, it * Be, !0), at.rows === 4 && e.isContourConvex(at)) {
                            const Ct = at.data32S;
                            b.push([0, 1, 2, 3].map(zt => ({ x: Ct[zt * 2], y: Ct[zt * 2 + 1] })));
                            at.delete();
                            break;
                        }
                        at.delete();
                    }
                }
                const Er = e.minAreaRect(kn), kr = e.RotatedRect.points(Er);
                b.push(kr.map(Ie => ({ x: Ie.x, y: Ie.y })));
                kn.delete();
                et.delete();
            }
        };
        X(W, e.RETR_LIST);
        X(G, e.RETR_LIST);
        b.push(...houghQuads(e, N, o, s));
        return scoreReferenceQuads({ width: o, height: s, data: u, white: w, gx: E, gy: F, quads: b }, n, r, debug);
    }
    finally {
        for (const x of h)
            try {
                x.delete();
            }
            catch { }
    }
}
export function scoreReferenceQuads({ width: o, height: s, data: u, white: w, gx: E, gy: F, quads: b }, n, r, debug) {
        const ne = vu[n], oe = Math.min(ne.totalWidthMm, ne.totalHeightMm) / Math.max(ne.totalWidthMm, ne.totalHeightMm), te = ee => Gl(ee.map(j => ({ x: j.x / o, y: j.y / s }))).map(j => ({ x: j.x * o, y: j.y * s })), Z = Hf(n, "bottom"), re = Math.min(Z.innerWmm, Z.innerHmm) / Math.max(Z.innerWmm, Z.innerHmm), q = [];
        for (const ee of b) {
            const j = te(ee), ie = [gt(j[0], j[1]), gt(j[1], j[2]), gt(j[2], j[3]), gt(j[3], j[0])], Ze = (ie[0] + ie[2]) / 2, je = (ie[1] + ie[3]) / 2;
            if (Math.abs(Math.log(Math.min(Ze, je) / Math.max(Ze, je) / re)) > .2 || bc(j) > 20)
                continue;
            const ht = j.map(et => ({ x: et.x / o, y: et.y / s }));
            for (const et of ["bottom", "top", "left", "right"])
                q.push(xh(ht, n, et).map(kn => ({ x: kn.x * o, y: kn.y * s })));
        }
        if (debug) debug.raw = [...b, ...q].map(candidate => te(candidate).map(p => ({ x: p.x / o, y: p.y / s })));
        const Ut = [...b, ...q].map(ee => te(ee)).map(ee => { const j = [gt(ee[0], ee[1]), gt(ee[1], ee[2]), gt(ee[2], ee[3]), gt(ee[3], ee[0])], ie = Math.min((j[0] + j[2]) / 2, (j[1] + j[3]) / 2) / Math.max((j[0] + j[2]) / 2, (j[1] + j[3]) / 2); return { q: ee, v: Math.exp(-((Math.log(ie / oe) / .3) ** 2)) * Math.max(0, 1 - bc(ee) / 45) }; }).sort((ee, j) => j.v - ee.v).slice(0, 200), On = [];
        for (const { q: ee } of Ut) {
            const j = ee, ie = bw(j) / (o * s);
            if (ie < .005 || ie > .97)
                continue;
            const Ze = [gt(j[0], j[1]), gt(j[1], j[2]), gt(j[2], j[3]), gt(j[3], j[0])], je = (Ze[0] + Ze[2]) / 2, ht = (Ze[1] + Ze[3]) / 2, et = Math.min(je, ht) / Math.max(je, ht), kn = Math.abs(Math.log(et / oe)), Er = Math.exp(-((kn / .11) ** 2)), kr = Math.max(0, 1 - bc(j) / 30);
            let Be = 0, it = 1;
            for (let Ue = 0; Ue < 4; Ue++) {
                const de = j[Ue], tt = j[(Ue + 1) % 4], Pt = tt.x - de.x, Dn = tt.y - de.y, jn = Math.hypot(Pt, Dn) || 1, Sn = -Dn / jn, $t = Pt / jn;
                let lt = 0;
                for (let Sr = 0; Sr < 30; Sr++) {
                    const Fe = .1 + .8 * Sr / 29, Mr = de.x + Pt * Fe, so = de.y + Dn * Fe;
                    let nr = 0;
                    for (let io = -2; io <= 2; io++) {
                        const rr = Math.round(Mr + Sn * io), or = Math.round(so + $t * io);
                        if (!(rr < 1 || or < 1 || rr >= o - 1 || or >= s - 1)) {
                            (nr = Math.max(nr, Math.abs(E[or * o + rr] * Sn + F[or * o + rr] * $t)));
                        }
                    }
                    if (nr > 14) {
                        lt++;
                    }
                }
                const tr = lt / 30;
                Be += tr;
                it = Math.min(it, tr);
            }
            const at = .5 * (Be / 4) + .5 * it, Ct = (Ue, de) => { const tt = { x: j[0].x + (j[1].x - j[0].x) * Ue, y: j[0].y + (j[1].y - j[0].y) * Ue }, Pt = { x: j[3].x + (j[2].x - j[3].x) * Ue, y: j[3].y + (j[2].y - j[3].y) * Ue }; return { x: tt.x + (Pt.x - tt.x) * de, y: tt.y + (Pt.y - tt.y) * de }; }, zt = Ue => { const de = Math.round(Ue.x), tt = Math.round(Ue.y); return de >= 0 && tt >= 0 && de < o && tt < s && w[tt * o + de] ? 1 : 0; };
            let un = 0, frame = 0;
            for (const Ue of ["bottom", "top", "left", "right"]) {
                const de = Hf(n, Ue);
                frame = Math.max(frame, frameSupport(u, o, s, j, de));
                const tt = de.left + de.innerWmm + de.right, Pt = de.top + de.innerHmm + de.bottom;
                let Dn = 0;
                for (let $t = 0; $t < 12; $t++) {
                    const lt = .2 + .6 * $t / 11;
                    Dn += zt(Ct(de.left / 2 / tt, lt)) + zt(Ct(1 - de.right / 2 / tt, lt)) + zt(Ct(lt, de.top / 2 / Pt)) + zt(Ct(lt, 1 - de.bottom / 2 / Pt));
                }
                let jn = 0, Sn = 0;
                for (let $t = 0; $t < 6; $t++)
                    for (let lt = 0; lt < 6; lt++) {
                        const tr = (de.left + de.innerWmm * (.2 + .6 * $t / 5)) / tt, Sr = (de.top + de.innerHmm * (.2 + .6 * lt / 5)) / Pt;
                        jn += 1 - zt(Ct(tr, Sr));
                        Sn++;
                    }
                un = Math.max(un, .5 * (Dn / 48) + .5 * (jn / Sn));
            }
            const ro = .3 + .7 * Math.min(1, ie / .28) ** 3, oo = (.75 + .25 * Er) * (.9 + .1 * Math.sqrt(kr)) * at * frame;
            if (!(r == null)) {
                r.push({ quad: j.map(Ue => ({ x: Ue.x / o, y: Ue.y / s })), score: oo, parts: { frame, sAsp: Er, sAng: kr, sEdge: at, sWhite: un, sArea: ro, ratio: ie } });
            }
            On.push({ quad: j, score: oo, ratio: ie });
        }
        const St = On.reduce((ee, j) => Math.max(ee, j.score), 0), ln = On.filter(ee => ee.score >= St * .95).sort((ee, j) => j.ratio - ee.ratio)[0] ?? null;
        return !ln || ln.score < Aw ? null : Gl(ln.quad.map(ee => ({ x: ee.x / o, y: ee.y / s })));
}
export { Rw as referenceDetect };
function qg(e) {
    const t = [[0, 0], [1, 0], [1, 1], [0, 1]], n = e.map(a => [a.x, a.y]), r = [], o = [];
    for (let a = 0; a < 4; a++) {
        const [l, u] = t[a], [c, f] = n[a];
        r.push([l, u, 1, 0, 0, 0, -l * c, -u * c]);
        o.push(c);
        r.push([0, 0, 0, l, u, 1, -l * f, -u * f]);
        o.push(f);
    }
    const s = 8;
    for (let a = 0; a < s; a++) {
        let l = a;
        for (let c = a + 1; c < s; c++)
            if (Math.abs(r[c][a]) > Math.abs(r[l][a])) {
                (l = c);
            }
        [r[a], r[l]] = [r[l], r[a]];
        [o[a], o[l]] = [o[l], o[a]];
        const u = r[a][a] || 1e-12;
        for (let c = a + 1; c < s; c++) {
            const f = r[c][a] / u;
            o[c] -= f * o[a];
            for (let d = a; d < s; d++)
                r[c][d] -= f * r[a][d];
        }
    }
    const i = new Array(8).fill(0);
    for (let a = s - 1; a >= 0; a--) {
        let l = o[a];
        for (let u = a + 1; u < s; u++)
            l -= r[a][u] * i[u];
        i[a] = l / (r[a][a] || 1e-12);
    }
    return new Float32Array([i[0], i[3], i[6], i[1], i[4], i[7], i[2], i[5], 1]);
}
function Zg(e, t, n, r) { const o = (c, f) => Math.hypot((c.x - f.x) * t, (c.y - f.y) * n), s = (o(e[0], e[1]) + o(e[3], e[2])) / 2, i = (o(e[0], e[3]) + o(e[1], e[2])) / 2, a = vu[r], l = i > s, u = a.totalHeightMm > a.totalWidthMm; return l === u ? ["bottom", "top"] : ["left", "right"]; }
function uw(e, t, n, r, o = "mini") {
    const s = qg(r), i = (d, p) => { const y = s[2] * d + s[5] * p + s[8] || 1e-6, v = Math.round(Math.max(0, Math.min(1, (s[0] * d + s[3] * p + s[6]) / y)) * (t - 1)), w = Math.round(Math.max(0, Math.min(1, (s[1] * d + s[4] * p + s[7]) / y)) * (n - 1)); return e[w * t + v]; }, a = d => {
        const p = [];
        for (let v = 0; v < 15; v++) {
            const w = .2 + v / 14 * .6;
            let h = 0, m = .15;
            for (let x = 2; x <= 28; x++) {
                const _ = x * .01, M = d === "left" ? _ : d === "right" ? 1 - _ : w, S = d === "top" ? _ : d === "bottom" ? 1 - _ : w, A = i(M, S);
                if (x > 3 && Math.abs(A - h) > 18) {
                    m = _;
                    break;
                }
                h = A;
            }
            p.push(m);
        }
        return p.sort((v, w) => v - w), p[p.length >> 1];
    }, [l, u] = Zg(r, t, n, o), c = a(l), f = a(u);
    return Math.abs(c - f) < .02 || c > f ? l : u;
}
export { uw as referenceMargin };
