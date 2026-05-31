import React, { useState, useEffect, useMemo, useRef } from "react";

/* ============================================================================
 *  POINT & FIGURE ENGINE — pure functions, zero React.
 *  Lifts straight into a Vite project as /src/pf/engine.js.
 *  Production swaps the replay feed for the Schwab 5-min stream; engine untouched.
 * ==========================================================================*/
const boxIndex = (p, box) => Math.floor(p / box + 1e-9);
const boxPrice = (b, box) => +(b * box).toFixed(4);

function buildPF(bars, { box, reversal }) {
  const cols = [];
  let cur = null;
  for (let i = 0; i < bars.length; i++) {
    const hi = boxIndex(bars[i].high, box);
    const lo = boxIndex(bars[i].low, box);
    if (!cur) {
      cur = { dir: "X", top: hi, bottom: lo, start: i, end: i };
      cols.push(cur);
      continue;
    }
    if (cur.dir === "X") {
      if (hi > cur.top) { cur.top = hi; cur.end = i; }
      else if (cur.top - lo >= reversal) {
        cur = { dir: "O", top: cur.top - 1, bottom: lo, start: i, end: i };
        cols.push(cur);
      } else cur.end = i;
    } else {
      if (lo < cur.bottom) { cur.bottom = lo; cur.end = i; }
      else if (hi - cur.bottom >= reversal) {
        cur = { dir: "X", bottom: cur.bottom + 1, top: hi, start: i, end: i };
        cols.push(cur);
      } else cur.end = i;
    }
  }
  return cols;
}

// Volume aggregated PER P&F COLUMN (not per time bar) — per the spec.
function columnVolumes(cols, bars) {
  return cols.map((c) => {
    let v = 0;
    for (let i = c.start; i <= c.end; i++) v += bars[i]?.volume || 0;
    return v;
  });
}

function trendAnchors(cols) {
  const firstO = cols.findIndex((c) => c.dir === "O");
  const firstX = cols.findIndex((c) => c.dir === "X");
  return {
    bsl: firstO >= 0 ? { col: firstO, box: cols[firstO].bottom } : null,
    brl: firstX >= 0 ? { col: firstX, box: cols[firstX].top } : null,
  };
}
const bslAt = (a, c) => (a ? a.box + (c - a.col) : null);
const brlAt = (a, c) => (a ? a.box - (c - a.col) : null);

function detectSignals(cols, box) {
  const a = trendAnchors(cols);
  const out = [];
  let brlPierced = false, bslBroken = false; // fire trend-line events once per cross
  for (let i = 0; i < cols.length; i++) {
    const c = cols[i];
    const cand = []; // collect candidates, then keep the highest priority

    if (c.dir === "X") {
      if (i >= 4 && cols[i - 2].dir === "X" && cols[i - 4].dir === "X"
          && cols[i - 2].top === cols[i - 4].top && c.top > cols[i - 2].top) {
        cand.push({ p: 3, type: "Triple Top Breakout", code: "3T", side: "bull", price: boxPrice(cols[i - 2].top + 1, box) });
      } else if (i >= 2 && c.top > cols[i - 2].top) {
        cand.push({ p: 2, type: "Double Top Breakout", code: "2T", side: "bull", price: boxPrice(cols[i - 2].top + 1, box) });
      }
      const pierces = a.brl && i > a.brl.col && c.top > brlAt(a.brl, i);
      if (pierces && !brlPierced) {
        cand.push({ p: 1, type: "BRL Pierce", code: "BRL", side: "bull", price: boxPrice(c.top, box) });
      }
      brlPierced = pierces; // reset when price falls back under the line
    } else {
      if (i >= 4 && cols[i - 2].dir === "O" && cols[i - 4].dir === "O"
          && cols[i - 2].bottom === cols[i - 4].bottom && c.bottom < cols[i - 2].bottom) {
        cand.push({ p: 3, type: "Triple Bottom Breakdown", code: "3B", side: "bear", price: boxPrice(cols[i - 2].bottom - 1, box) });
      } else if (i >= 2 && c.bottom < cols[i - 2].bottom) {
        cand.push({ p: 2, type: "Double Bottom Breakdown", code: "2B", side: "bear", price: boxPrice(cols[i - 2].bottom - 1, box) });
      }
      const breaks = a.bsl && i > a.bsl.col && c.bottom < bslAt(a.bsl, i);
      if (breaks && !bslBroken) {
        cand.push({ p: 1, type: "BSL Break", code: "BSL", side: "bear", price: boxPrice(c.bottom, box) });
      }
      bslBroken = breaks;
    }

    if (cand.length) {
      cand.sort((x, y) => y.p - x.p);
      const best = cand[0];
      out.push({ col: i, type: best.type, code: best.code, side: best.side, price: best.price });
    }
  }
  return out;
}

/* ============================================================================
 *  DEMO FEED — deterministic synthetic 5-min bars per symbol.
 *  Replace genSeries() with a CSV loader of real Schwab history for the Loom.
 * ==========================================================================*/
function genSeries(waypoints, seed, n = 11) {
  let s = seed;
  const rand = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const bars = [];
  let t = new Date("2026-05-29T13:30:00Z").getTime();
  let prev = waypoints[0];
  for (let w = 0; w < waypoints.length - 1; w++) {
    const a = waypoints[w], b = waypoints[w + 1];
    for (let k = 1; k <= n; k++) {
      const close = a + (b - a) * (k / n) + (rand() - 0.5) * 0.6;
      const high = Math.max(prev, close) + rand() * 0.4;
      const low = Math.min(prev, close) - rand() * 0.4;
      bars.push({
        time: t, open: +prev.toFixed(2), high: +high.toFixed(2),
        low: +low.toFixed(2), close: +close.toFixed(2),
        volume: Math.round(7000 + rand() * 16000),
      });
      prev = close; t += 5 * 60 * 1000;
    }
  }
  return bars;
}

const SYMBOLS = [
  { sym: "AAPL", box: 1, reversal: 3, bars: genSeries([100, 110, 105, 113, 104, 109], 1337) },
  { sym: "NVDA", box: 2, reversal: 3, bars: genSeries([120, 134, 128, 142, 138, 150], 4242) },
  { sym: "TSLA", box: 2, reversal: 3, bars: genSeries([260, 248, 256, 240, 250, 232], 9001) },
];

/* ============================================================================
 *  AUDIO — distinct bull/bear tones. Context created on first user gesture
 *  (the "Enable alerts" pill) so iOS Safari unlocks playback.
 * ==========================================================================*/
function beep(ctx, side) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.connect(g); g.connect(ctx.destination);
  const now = ctx.currentTime;
  if (side === "bull") {
    o.frequency.setValueAtTime(523, now);
    o.frequency.exponentialRampToValueAtTime(784, now + 0.16);
  } else {
    o.frequency.setValueAtTime(392, now);
    o.frequency.exponentialRampToValueAtTime(247, now + 0.22);
  }
  g.gain.setValueAtTime(0.0001, now);
  g.gain.exponentialRampToValueAtTime(0.26, now + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
  o.start(now); o.stop(now + 0.32);
}

/* ============================================================================
 *  THEME
 * ==========================================================================*/
const C = {
  bg: "#070a0e", panel: "#0e131a", panel2: "#0b0f15", line: "#1b232e",
  grid: "#141a23", text: "#c9d4e3", dim: "#5b6675", faint: "#3a4350",
  bull: "#3fb950", bear: "#f0506e", brl: "#f0a020", bsl: "#2f81f7",
  accent: "#eef3f8", vol: "#243140",
};
const SIG_COLOR = (side) => (side === "bull" ? C.bull : C.bear);

const fmtTime = (ms) =>
  new Date(ms).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });

/* ============================================================================
 *  CHART CARD — P&F grid + 45° lines + per-column volume strip
 * ==========================================================================*/
function ChartCard({ symbol, cursor, audioRef, audioOnRef, onSignal, focused, onFocus }) {
  const seenRef = useRef(new Set());
  const { sym, box, reversal, bars } = symbol;
  const visible = bars.slice(0, cursor);
  const cols = useMemo(() => buildPF(visible, { box, reversal }), [cursor, box, reversal]);
  const vols = useMemo(() => columnVolumes(cols, visible), [cols, visible]);
  const anchors = useMemo(() => trendAnchors(cols), [cols]);
  const signals = useMemo(() => detectSignals(cols, box), [cols, box]);
  const cur = visible[visible.length - 1];

  useEffect(() => {
    const nowBar = cur;
    signals.forEach((s) => {
      const key = `${sym}|${s.type}|${s.col}`;
      if (!seenRef.current.has(key)) {
        seenRef.current.add(key);
        onSignal({ ...s, sym, t: nowBar?.time, key });
        if (audioOnRef.current && audioRef.current) beep(audioRef.current, s.side);
      }
    });
    // eslint-disable-next-line
  }, [signals.length]);

  useEffect(() => { seenRef.current = new Set(); }, [box, reversal]);

  // geometry
  const cw = focused ? 30 : 22, ch = focused ? 22 : 15;
  const padL = 6, padR = 46, padT = 14;
  let minB = Infinity, maxB = -Infinity;
  cols.forEach((c) => { minB = Math.min(minB, c.bottom); maxB = Math.max(maxB, c.top); });
  if (!isFinite(minB)) { minB = 0; maxB = 1; }
  minB -= 1; maxB += 1;
  const rows = maxB - minB + 1;
  const gridH = rows * ch;
  const volH = focused ? 46 : 34;
  const W = padL + Math.max(cols.length, 1) * cw + padR;
  const H = padT + gridH + 8 + volH;
  const x = (ci) => padL + ci * cw + cw / 2;
  const y = (b) => padT + (maxB - b) * ch + ch / 2;
  const maxVol = Math.max(1, ...vols);

  const sigByCol = {};
  signals.forEach((s) => (sigByCol[s.col] = s));

  const bslPts = [], brlPts = [];
  if (anchors.bsl)
    for (let c = anchors.bsl.col; c < cols.length; c++) {
      const b = bslAt(anchors.bsl, c);
      if (b >= minB && b <= maxB) bslPts.push(`${x(c)},${y(b)}`);
    }
  if (anchors.brl)
    for (let c = anchors.brl.col; c < cols.length; c++) {
      const b = brlAt(anchors.brl, c);
      if (b >= minB && b <= maxB) brlPts.push(`${x(c)},${y(b)}`);
    }

  const last = cols[cols.length - 1];
  const up = cur && bars[cursor - 2] ? cur.close >= bars[cursor - 2].close : true;

  return (
    <div
      onClick={onFocus}
      style={{
        background: C.panel2, border: `1px solid ${focused ? C.bsl + "55" : C.line}`,
        borderRadius: 10, padding: 12, cursor: focused ? "default" : "pointer",
        boxShadow: focused ? `0 0 0 1px ${C.bsl}22, 0 10px 40px #0008` : "none",
        transition: "border-color .2s",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
          <span style={{ fontSize: 15, fontWeight: 600, color: C.accent, letterSpacing: ".02em" }}>{sym}</span>
          <span style={{ fontSize: 9, color: C.dim, textTransform: "uppercase", letterSpacing: ".1em" }}>
            box {box} · {reversal}-box rev
          </span>
        </div>
        <span style={{ fontSize: 15, fontWeight: 600, color: up ? C.bull : C.bear }}>
          {cur ? cur.close.toFixed(2) : "--"}
        </span>
      </div>

      <div style={{ overflowX: "auto" }}>
        <svg width={W} height={H} style={{ display: "block" }}>
          {/* price gridlines */}
          {Array.from({ length: rows }, (_, i) => minB + i).map((b) => (
            <g key={b}>
              <line x1={padL} x2={W - padR + 3} y1={y(b)} y2={y(b)} stroke={C.grid} strokeWidth={1} />
              {(b % (focused ? 2 : 4) === 0) && (
                <text x={W - padR + 7} y={y(b) + 3} fill={C.dim} fontSize={9}>
                  {boxPrice(b, box).toFixed(0)}
                </text>
              )}
            </g>
          ))}

          {/* 45° trend lines */}
          {brlPts.length > 1 && (
            <polyline points={brlPts.join(" ")} fill="none" stroke={C.brl} strokeWidth={1.4} strokeDasharray="4 3" opacity={0.85} />
          )}
          {bslPts.length > 1 && (
            <polyline points={bslPts.join(" ")} fill="none" stroke={C.bsl} strokeWidth={1.4} strokeDasharray="4 3" opacity={0.85} />
          )}

          {/* columns */}
          {cols.map((c, ci) => {
            const r = Math.min(cw, ch) * 0.34;
            const items = [];
            for (let b = c.bottom; b <= c.top; b++) {
              const cx = x(ci), cy = y(b);
              if (c.dir === "X") {
                items.push(
                  <g key={b} stroke={C.bull} strokeWidth={1.8} strokeLinecap="round" opacity={0.95}>
                    <line x1={cx - r} y1={cy - r} x2={cx + r} y2={cy + r} />
                    <line x1={cx - r} y1={cy + r} x2={cx + r} y2={cy - r} />
                  </g>
                );
              } else {
                items.push(<circle key={b} cx={cx} cy={cy} r={r} fill="none" stroke={C.bear} strokeWidth={1.8} opacity={0.95} />);
              }
            }
            const sig = sigByCol[ci];
            return (
              <g key={ci}>
                {items}
                {sig && (() => {
                  const bull = sig.side === "bull";
                  const anchorB = bull ? c.top : c.bottom;
                  const ly = y(anchorB) + (bull ? -ch * 1.05 : ch * 1.05);
                  const w = sig.code.length * 7 + 12;
                  return (
                    <g>
                      <line x1={x(ci)} y1={y(anchorB) + (bull ? -ch * 0.4 : ch * 0.4)} x2={x(ci)} y2={ly + (bull ? 5 : -5)}
                        stroke={SIG_COLOR(sig.side)} strokeWidth={1} opacity={0.7} />
                      <rect x={x(ci) - w / 2} y={ly - 8} width={w} height={16} rx={4}
                        fill={SIG_COLOR(sig.side)} opacity={0.95}>
                        <animate attributeName="opacity" values="0.5;1;0.95" dur="0.6s" repeatCount="1" />
                      </rect>
                      <text x={x(ci)} y={ly + 3.5} textAnchor="middle" fontSize={9.5} fontWeight={700}
                        fill="#06080b" style={{ fontFamily: "'IBM Plex Mono', monospace" }}>
                        {bull ? "▲" : "▼"}{sig.code}
                      </text>
                    </g>
                  );
                })()}
              </g>
            );
          })}

          {/* per-column volume strip */}
          <line x1={padL} x2={W - padR} y1={padT + gridH + 6} y2={padT + gridH + 6} stroke={C.line} strokeWidth={1} />
          {vols.map((v, ci) => {
            const h = (v / maxVol) * (volH - 6);
            return (
              <rect key={ci} x={x(ci) - cw * 0.3} y={padT + gridH + 8 + (volH - 8 - h)}
                width={cw * 0.6} height={Math.max(1, h)} fill={cols[ci].dir === "X" ? C.bull : C.bear} opacity={0.32} rx={1} />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

/* ============================================================================
 *  APP
 * ==========================================================================*/
const TOTAL = Math.max(...SYMBOLS.map((s) => s.bars.length));

export default function App() {
  const [cursor, setCursor] = useState(2);
  const [live, setLive] = useState(true);
  const [speed, setSpeed] = useState(950);
  const [feed, setFeed] = useState([]);
  const [audioOn, setAudioOn] = useState(false);
  const [focusIdx, setFocusIdx] = useState(0);
  const audioRef = useRef(null);
  const audioOnRef = useRef(false);

  // auto-stream
  useEffect(() => {
    if (!live) return;
    if (cursor >= TOTAL) { setLive(false); return; }
    const id = setTimeout(() => setCursor((c) => c + 1), speed);
    return () => clearTimeout(id);
  }, [live, cursor, speed]);

  const onSignal = (s) => setFeed((F) => [s, ...F].slice(0, 60));

  const enableAudio = () => {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!audioRef.current) audioRef.current = new AC();
    if (audioRef.current.state === "suspended") audioRef.current.resume();
    audioOnRef.current = true;
    setAudioOn(true);
    beep(audioRef.current, "bull"); // confirmation tone so you know it works
  };

  const restart = () => { setCursor(2); setFeed([]); setLive(true); };

  const exportCSV = () => {
    const rows = [["timestamp_utc", "symbol", "signal", "side", "price"],
      ...[...feed].reverse().map((s) => [new Date(s.t).toISOString(), s.sym, s.type, s.side, s.price])];
    const csv = rows.map((r) => r.join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = "pf_signals.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const clockMs = (SYMBOLS[0].bars[Math.min(cursor, TOTAL) - 1] || SYMBOLS[0].bars[0]).time;

  const pill = {
    fontSize: 11, padding: "6px 12px", borderRadius: 20, border: `1px solid ${C.line}`,
    background: C.panel, color: C.text, cursor: "pointer", letterSpacing: ".03em",
  };

  return (
    <div className="pf-root" style={{ background: C.bg, minHeight: "100vh", color: C.text,
      fontFamily: "'IBM Plex Mono', ui-monospace, monospace" }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&display=swap');
        *{box-sizing:border-box;}
        @keyframes pulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.35;transform:scale(.8);}}
        @keyframes slidein{from{opacity:0;transform:translateX(8px);}to{opacity:1;transform:none;}}
        input[type=range]{accent-color:${C.bsl};}
        ::-webkit-scrollbar{height:7px;width:7px;}::-webkit-scrollbar-thumb{background:${C.line};border-radius:4px;}
        .pf-root{padding:18px;}
        .pf-main{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:16px;align-items:start;}
        .pf-sub{display:grid;grid-template-columns:1fr 1fr;gap:14px;}
        .pf-feed{position:sticky;top:14px;}
        @media (max-width:820px){
          .pf-root{padding:12px;}
          .pf-main{grid-template-columns:1fr;}
          .pf-sub{grid-template-columns:1fr 1fr;}
          .pf-feed{position:static;}
          .pf-feed .pf-feed-list{max-height:240px;}
        }
        @media (max-width:520px){
          .pf-sub{grid-template-columns:1fr;}
          .pf-topbar-actions{width:100%;justify-content:flex-start;}
        }
      `}</style>

      {/* top bar */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div>
            <div style={{ fontSize: 17, fontWeight: 600, color: C.accent, letterSpacing: ".01em" }}>P&amp;F INTRADAY DASHBOARD</div>
            <div style={{ fontSize: 9.5, color: C.dim, textTransform: "uppercase", letterSpacing: ".12em", marginTop: 3 }}>
              Phase 0 · visual validation · 5-min bars
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "5px 11px", border: `1px solid ${live ? C.bull + "55" : C.line}`, borderRadius: 20, background: C.panel }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: live ? C.bull : C.dim, display: "inline-block", animation: live ? "pulse 1.4s infinite" : "none" }} />
            <span style={{ fontSize: 11, color: live ? C.bull : C.dim, letterSpacing: ".08em" }}>{live ? "LIVE" : "SESSION END"}</span>
          </div>
          <div style={{ fontSize: 12, color: C.dim }}>{fmtTime(clockMs)} <span style={{ color: C.faint }}>UTC</span></div>
        </div>

        <div className="pf-topbar-actions" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {!audioOn ? (
            <button style={{ ...pill, borderColor: C.bsl + "66", color: C.bsl }} onClick={enableAudio}>🔊 Enable alerts</button>
          ) : (
            <span style={{ fontSize: 11, color: C.bull }}>🔊 Alerts armed</span>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <span style={{ fontSize: 9.5, color: C.dim, textTransform: "uppercase", letterSpacing: ".1em" }}>Speed</span>
            <input type="range" min={200} max={1500} value={1700 - speed} onChange={(e) => setSpeed(1700 - +e.target.value)} style={{ width: 90 }} />
          </div>
          <button style={pill} onClick={restart}>↺ Restart</button>
          <button style={{ ...pill, opacity: feed.length ? 1 : 0.45 }} onClick={exportCSV} disabled={!feed.length}>⤓ CSV</button>
        </div>
      </div>

      {/* main layout */}
      <div className="pf-main">
        <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
          {/* focused chart */}
          <ChartCard symbol={SYMBOLS[focusIdx]} cursor={cursor} audioRef={audioRef} audioOnRef={audioOnRef} onSignal={onSignal} focused onFocus={() => {}} />
          {/* the rest in a row */}
          <div className="pf-sub">
            {SYMBOLS.map((s, i) => i !== focusIdx && (
              <ChartCard key={s.sym} symbol={s} cursor={cursor} audioRef={audioRef} audioOnRef={audioOnRef} onSignal={onSignal} focused={false} onFocus={() => setFocusIdx(i)} />
            ))}
          </div>
        </div>

        {/* signal feed */}
        <div className="pf-feed" style={{ background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 10, padding: 14, alignSelf: "start" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <span style={{ fontSize: 10, color: C.dim, textTransform: "uppercase", letterSpacing: ".12em" }}>Signal log</span>
            <span style={{ fontSize: 11, color: C.accent }}>{feed.length}</span>
          </div>
          {!feed.length && (
            <div style={{ color: C.dim, fontSize: 12, padding: "16px 0", lineHeight: 1.6 }}>
              Streaming live… signals annotate the charts and stack here as columns form.
            </div>
          )}
          <div className="pf-feed-list" style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 520, overflowY: "auto" }}>
            {feed.map((s) => (
              <div key={s.key} style={{ animation: "slidein .25s ease", background: C.panel, border: `1px solid ${C.line}`,
                borderLeft: `3px solid ${SIG_COLOR(s.side)}`, borderRadius: 6, padding: "8px 10px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <span style={{ fontSize: 11, fontWeight: 600, color: C.accent }}>{s.sym}</span>
                  <span style={{ fontSize: 11, color: C.accent }}>{s.price.toFixed(2)}</span>
                </div>
                <div style={{ fontSize: 11, color: SIG_COLOR(s.side), marginTop: 2 }}>{s.type}</div>
                <div style={{ fontSize: 9.5, color: C.dim, marginTop: 2 }}>{fmtTime(s.t)} UTC</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* legend / footer */}
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 16, fontSize: 10.5, color: C.dim }}>
        <Leg c={C.bull} t="✕  X column (rising)" />
        <Leg c={C.bear} t="○  O column (falling)" />
        <Leg c={C.brl} t="╱  BRL — 45° resistance" />
        <Leg c={C.bsl} t="╱  BSL — 45° support" />
        <span style={{ marginLeft: "auto", color: C.faint }}>
          replayed history → production: Schwab live stream · volume aggregated per column · alerts unlock on first tap (iOS-safe)
        </span>
      </div>
    </div>
  );
}

function Leg({ c, t }) {
  return (
    <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
      <span style={{ color: c, fontWeight: 700 }}>{t.slice(0, 1)}</span>
      <span>{t.slice(2)}</span>
    </span>
  );
}