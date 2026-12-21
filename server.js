// Audio Twin Finder — a small server with no npm dependencies.
// Needs Node 22.5+ (uses the built-in node:sqlite module and global fetch).
//   node server.js            -> http://localhost:3000
// Storage: a local SQLite file by default, or a Turso database when
// TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are set (for free hosts with no disk).
// See README.md for all environment variables.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, "twins.db");
// Render sets RENDER_EXTERNAL_URL automatically, so alert links work without extra setup.
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const PUBLIC = path.join(__dirname, "public");

// A pair must score at least SHOW to be listed, and REVEAL to show socials and trigger alerts.
const SHOW = 0.5;
const REVEAL = 0.75;

// ---------- storage ----------
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL,
    data TEXT NOT NULL,   -- what twins may see / what we match on
    email TEXT,           -- private: never sent to other people
    phone TEXT,           -- private: never sent to other people
    created INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS notified (
    who TEXT NOT NULL,    -- entry that got the alert
    about TEXT NOT NULL,  -- entry they were told about
    PRIMARY KEY (who, about)
  )`,
];

// q(sql, args) -> array of row objects, for either backend.
let q;
if (process.env.TURSO_DATABASE_URL) {
  const base = process.env.TURSO_DATABASE_URL.replace(/^(libsql|turso):\/\//, "https://").replace(/\/$/, "");
  const token = process.env.TURSO_AUTH_TOKEN || "";
  const arg = (v) => v == null ? { type: "null" }
    : typeof v === "number" ? (Number.isInteger(v) ? { type: "integer", value: String(v) } : { type: "float", value: v })
    : { type: "text", value: String(v) };
  const val = (c) => c == null || c.type === "null" ? null : c.type === "integer" ? Number(c.value) : c.value;
  q = async (sql, args = []) => {
    const r = await fetch(base + "/v2/pipeline", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ requests: [{ type: "execute", stmt: { sql, args: args.map(arg) } }, { type: "close" }] }),
    });
    if (!r.ok) throw new Error(`Database error ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const res = (await r.json()).results[0];
    if (res.type !== "ok") throw new Error("Database error: " + JSON.stringify(res.error || res).slice(0, 200));
    const { cols, rows } = res.response.result;
    return rows.map((row) => Object.fromEntries(cols.map((c, i) => [c.name, val(row[i])])));
  };
  console.log("Storage: Turso");
} else {
  const { DatabaseSync } = require("node:sqlite");
  const local = new DatabaseSync(DB_PATH);
  q = async (sql, args = []) => {
    const st = local.prepare(sql);
    return /^\s*(select|with)/i.test(sql) ? st.all(...args) : (st.run(...args), []);
  };
  console.log("Storage: " + DB_PATH);
}
const one = async (sql, args) => (await q(sql, args))[0];
// Create tables on first use; if the database can't be reached, log it and retry on the next request.
let readyP = null;
const ready = () => (readyP ||= (async () => { for (const s of SCHEMA) await q(s); })().catch((e) => { readyP = null; throw e; }));
ready().catch((e) => console.error("Database not reachable yet:", e.message));

// ---------- normalising ----------
const SIGNS = ["aries","taurus","gemini","cancer","leo","virgo","libra","scorpio","sagittarius","capricorn","aquarius","pisces"];
const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];

const clean = (s, max = 80) => String(s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, max);
const key = (s) => clean(s, 200).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[‘’']/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

const normAge = (v) => { const n = parseInt(v, 10); return n >= 13 && n <= 110 ? n : null; };
const normSign = (v) => { const k = key(v); return SIGNS.find((s) => k.includes(s)) || null; };
function normTime(v) {
  const k = key(v);
  if (k.includes("night")) return "night";
  return ["morning", "afternoon", "evening"].find((t) => k.includes(t)) || null;
}
function normJoined(v) {
  // "2020-02", "February 2020", "feb 2020" -> "2020-02"; a bare year -> "2020"
  const s = String(v ?? "");
  const iso = s.match(/^\s*(\d{4})-(\d{1,2})\s*$/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}`;
  const k = key(s);
  const y = k.match(/\b(19\d{2}|20\d{2})\b/);
  const mi = MONTHS.findIndex((mo) => new RegExp(`\\b${mo.slice(0, 3)}`).test(k));
  if (y && mi >= 0) return `${y[1]}-${String(mi + 1).padStart(2, "0")}`;
  return y ? y[1] : null;
}
function normPlace(v) {
  const parts = clean(v, 120).split(",").map(key).filter(Boolean);
  if (!parts.length) return null;
  return { city: parts[0], country: parts.length > 1 ? parts[parts.length - 1] : "" };
}
const normPerson = (p = {}) => ({
  age: normAge(p.age), sign: normSign(p.sign), place: normPlace(p.place),
  time: normTime(p.time), joined: normJoined(p.joined),
});
function normConn(c = {}) {
  const n = parseInt(c.shared, 10);
  const artists = [c.artistA, c.artistB].map(key).filter(Boolean).sort();
  return { shared: n >= 0 && n <= 100 ? n : null, song: key(c.song) || null, artists: artists.length === 2 ? artists : null };
}

// ---------- socials ----------
// Stored as handles; the page turns them into links. Twins only see these after a strong match.
const SOCIALS = {
  instagram: { re: /^[a-z0-9._]{1,30}$/i },
  tiktok: { re: /^[a-z0-9._]{2,24}$/i },
  x: { re: /^[a-z0-9_]{1,15}$/i },
  snapchat: { re: /^[a-z0-9._-]{3,15}$/i },
  discord: { re: /^[a-z0-9._]{2,32}$/i },
  spotify: { re: /^[a-z0-9._-]{1,64}$/i }, // Spotify user id from the profile link
};
function normSocials(s = {}) {
  const out = {};
  for (const [k, { re }] of Object.entries(SOCIALS)) {
    let v = clean(s[k], 200);
    if (!v) continue;
    // Accept pasted links: keep the last useful path part
    v = v.replace(/^https?:\/\/[^/]+\/(?:user\/|add\/|@)?/i, "").replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^@/, "");
    if (re.test(v)) out[k] = v;
  }
  return out;
}
const normEmail = (v) => { const s = clean(v, 120).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(s) ? s : null; };
function normPhone(v) {
  const s = clean(v, 30);
  if (!s) return null;
  let d = s.replace(/[^\d+]/g, "");
  if (!d.startsWith("+")) d = (d.length === 10 ? "+1" : "+") + d; // 10 digits -> assume Canada/US
  return /^\+\d{8,15}$/.test(d) ? d : null;
}

// ---------- scoring ----------
// How well does person `me` fit `card` (the twin card someone else got)?
function fit(me, card) {
  let got = 0, max = 0;
  const hit = [];
  const add = (w, ok, label) => { max += w; if (ok) { got += w; hit.push(label); } };
  if (me.age && card.age) add(2, me.age === card.age, "age");
  if (me.sign && card.sign) add(2, me.sign === card.sign, "star sign");
  if (me.place && card.place) {
    if (me.place.country && card.place.country) add(1, me.place.country === card.place.country, "country");
    add(1, me.place.city === card.place.city, "city");
  }
  if (me.time && card.time) add(1, me.time === card.time, "listening time");
  if (me.joined && card.joined) {
    const full = me.joined.length === 7 && card.joined.length === 7;
    add(full ? 2 : 1, full ? me.joined === card.joined : me.joined.slice(0, 4) === card.joined.slice(0, 4), "join date");
  }
  return { score: max ? got / max : 0, max, hit };
}

// "How we're connected" describes the pair, so both twins should have the same card.
function connFit(a, b) {
  let got = 0, max = 0;
  const hit = [];
  if (a.shared != null && b.shared != null) { max += 2; if (a.shared === b.shared) { got += 2; hit.push("shared artist count"); } }
  if (a.song && b.song) { max += 2; if (a.song === b.song) { got += 2; hit.push("most-played song"); } }
  if (a.artists && b.artists) { max += 1; if (a.artists.join() === b.artists.join()) { got += 1; hit.push("artist pair"); } }
  return { score: max ? got / max : 0, max, hit };
}

function compare(A, B) {
  const ab = fit(A.me, B.twin); // does A look like B's twin?
  const ba = fit(B.me, A.twin); // does B look like A's twin?
  const cn = connFit(A.conn, B.conn);
  if (ab.max < 4 || ba.max < 4) return null;
  // Age and star sign must agree both ways, otherwise it's not them.
  for (const f of [ab, ba]) if (!f.hit.includes("age") || !f.hit.includes("star sign")) return null;
  const parts = [[ab.score, 1], [ba.score, 1]];
  if (cn.max) parts.push([cn.score, 1.2]);
  const total = parts.reduce((s, [v, w]) => s + v * w, 0) / parts.reduce((s, [, w]) => s + w, 0);
  return { total, hit: [...new Set([...ab.hit, ...ba.hit, ...cn.hit])] };
}

// ---------- entries ----------
function readEntry(b) {
  const entry = {
    me: normPerson(b.me), twin: normPerson(b.twin), conn: normConn(b.conn),
    name: clean(b.name, 40), socials: normSocials(b.socials),
    raw: { me: pick(b.me), twin: pick(b.twin), conn: pickConn(b.conn) },
  };
  const email = b.notifyEmail ? normEmail(b.email) : null;
  const phone = b.notifyPhone ? normPhone(b.phone) : null;
  const missing = [];
  if (!entry.me.age) missing.push("your age");
  if (!entry.me.sign) missing.push("your star sign");
  if (!entry.twin.age) missing.push("your twin's age");
  if (!entry.twin.sign) missing.push("your twin's star sign");
  // Your own join date may be left out with "I don't know"; if given it must be a full month and year.
  if (b.joinedUnknown) entry.me.joined = null;
  else if (!entry.me.joined || entry.me.joined.length !== 7) missing.push("the month and year you joined Spotify (or tick \"I don't know\")");
  if (!entry.twin.joined || entry.twin.joined.length !== 7) missing.push("your twin's join month and year");
  if (!Object.keys(entry.socials).length) missing.push("at least one social (so your twin can find you)");
  if (b.notifyEmail && !email) missing.push("a valid email");
  if (b.notifyPhone && !phone) missing.push("a valid phone number");
  return { entry, email, phone, missing };
}
function pick(p = {}) { return { age: clean(p.age, 4), sign: clean(p.sign, 20), place: clean(p.place, 80), time: clean(p.time, 20), joined: clean(p.joined, 30) }; }
function pickConn(c = {}) { return { shared: clean(c.shared, 4), song: clean(c.song, 80), artistA: clean(c.artistA, 60), artistB: clean(c.artistB, 60) }; }

async function allMatches(id, data) {
  const out = [];
  for (const r of await q("SELECT id, data, email, phone, token FROM entries WHERE id != ?", [id])) {
    const other = JSON.parse(r.data);
    const c = compare(data, other);
    if (c && c.total >= SHOW) out.push({ row: r, other, ...c });
  }
  return out.sort((a, b) => b.total - a.total);
}

// What one person is allowed to see about a match
function publicView(m) {
  const strong = m.total >= REVEAL;
  return {
    score: Math.round(m.total * 100),
    strong,
    name: m.other.name || "Your twin",
    matched: m.hit,
    socials: strong ? m.other.socials : null,
    about: strong ? { age: m.other.raw.me.age, sign: m.other.raw.me.sign, place: m.other.raw.me.place } : null,
  };
}

// ---------- notifications ----------
async function sendEmail(to, subject, text) {
  if (!process.env.RESEND_API_KEY || !process.env.FROM_EMAIL) { console.log(`[email not configured] to=${to}: ${text}`); return; }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: process.env.FROM_EMAIL, to, subject, text }),
  });
  if (!r.ok) throw new Error(`email failed ${r.status}`);
}
async function sendSms(to, text) {
  const { TWILIO_SID: sid, TWILIO_TOKEN: tok, TWILIO_FROM: from } = process.env;
  if (!sid || !tok || !from) { console.log(`[sms not configured] to=${to}: ${text}`); return; }
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { authorization: "Basic " + Buffer.from(`${sid}:${tok}`).toString("base64"), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: to, From: from, Body: text }),
  });
  if (!r.ok) throw new Error(`sms failed ${r.status}`);
}

// When someone new joins, tell anyone who strongly matches them (once per pair).
async function alertTwins(newId, matches) {
  for (const m of matches) {
    if (m.total < REVEAL) continue;
    const { row } = m;
    if (!row.email && !row.phone) continue;
    if (await one("SELECT 1 AS x FROM notified WHERE who = ? AND about = ?", [row.id, newId])) continue;
    await q("INSERT INTO notified (who, about) VALUES (?, ?)", [row.id, newId]);
    const link = `${PUBLIC_URL}/#me=${row.id}.${row.token}`;
    const text = `Your Spotify audio twin just showed up (${Math.round(m.total * 100)}% match). See who they are: ${link}`;
    try {
      if (row.email) await sendEmail(row.email, "Your audio twin just showed up 🎧", text + "\n\nTo stop these, open your private link and delete your entry.");
      if (row.phone) await sendSms(row.phone, text + " Reply STOP to opt out.");
    } catch (e) { console.error("alert failed:", e.message); }
  }
}

// ---------- AI extraction (optional) ----------
// The Python service in extractor/ turns noisy OCR text into fields with an LLM.
// If it isn't configured or doesn't answer in time, the page uses its own regex parser.
const EXTRACTOR_URL = (process.env.EXTRACTOR_URL || "").replace(/\/$/, "");
async function extractFields(text) {
  if (!EXTRACTOR_URL) return null;
  const r = await fetch(EXTRACTOR_URL + "/extract", {
    method: "POST",
    headers: { "content-type": "application/json", "x-extractor-token": process.env.EXTRACTOR_TOKEN || "" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`extractor ${r.status}`);
  const { kind, fields } = await r.json();
  return { kind, fields };
}

// ---------- tiny rate limit ----------
const hits = new Map();
function limited(ip, max = 30) {
  const now = Date.now();
  const h = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  h.push(now); hits.set(ip, h);
  return h.length > max;
}

// ---------- http ----------
function send(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > 20_000) { reject(new Error("Request too big")); req.destroy(); } });
    req.on("end", () => { try { resolve(JSON.parse(s || "{}")); } catch { reject(new Error("Bad JSON")); } });
  });
}
const sameToken = (a, b) => typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8" };

// ---------- web standards: security headers, robots, sitemap, compression ----------
const HTTPS = PUBLIC_URL.startsWith("https://");
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "cross-origin-opener-policy": "same-origin",
  // Scripts and styles are inline and Tesseract loads from a CDN, so this policy only locks down
  // framing, plugins, <base> and form targets, which can't break the page.
  "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  ...(HTTPS ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {}),
};
const INDEX = path.join(PUBLIC, "index.html");
const fillSiteUrl = (html) => html.replaceAll("{{SITE_URL}}", PUBLIC_URL);
const ROBOTS = () => `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${PUBLIC_URL}/sitemap.xml\n`;
const SITEMAP = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${PUBLIC_URL}/</loc><lastmod>${fs.statSync(INDEX).mtime.toISOString().slice(0, 10)}</lastmod></url>
</urlset>\n`;
const NOT_FOUND = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Page not found · Audio Twin Finder</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1b0f26;color:#f1e8ff;font:16px/1.5 system-ui,sans-serif;text-align:center}a{color:#ffd75e}</style>
</head><body><main><h1>Page not found</h1><p><a href="/">Go to Audio Twin Finder</a></p></main></body></html>`;

// Sends a text or file body with caching, gzip when the browser accepts it, and HEAD support.
function sendBody(req, res, code, type, body, cache) {
  const headers = { "content-type": type, "cache-control": cache, vary: "Accept-Encoding" };
  if (/\bgzip\b/.test(req.headers["accept-encoding"] || "") && body.length > 1024) {
    body = zlib.gzipSync(body);
    headers["content-encoding"] = "gzip";
  }
  headers["content-length"] = body.length;
  res.writeHead(code, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

async function ownEntry(id, token) {
  const row = await one("SELECT * FROM entries WHERE id = ?", [String(id || "")]);
  return row && sameToken(token, row.token) ? row : null;
}
const count = async () => (await one("SELECT COUNT(*) AS n FROM entries")).n;
async function result(row) {
  const data = JSON.parse(row.data);
  const matches = await allMatches(row.id, data);
  return {
    id: row.id, token: row.token,
    entry: { ...data.raw, name: data.name, socials: data.socials, email: row.email || "", phone: row.phone || "" },
    matches: matches.slice(0, 5).map(publicView),
    total: await count(),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress;
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  try {
    if (url.pathname.startsWith("/api/")) {
      await ready();
      if (limited(ip)) return send(res, 429, { error: "Too many tries — wait a minute and try again." });

      if (req.method === "POST" && url.pathname === "/api/entry") {
        const b = await readBody(req);
        const { entry, email, phone, missing } = readEntry(b);
        if (missing.length) return send(res, 400, { error: "Still needed: " + missing.join(", ") });
        let id;
        if (b.id) {
          const own = await ownEntry(b.id, b.token);
          if (!own) return send(res, 403, { error: "That private link isn't valid any more." });
          id = own.id;
          await q("UPDATE entries SET data = ?, email = ?, phone = ? WHERE id = ?", [JSON.stringify(entry), email, phone, id]);
        } else {
          id = crypto.randomBytes(6).toString("base64url");
          const token = crypto.randomBytes(18).toString("base64url");
          await q("INSERT INTO entries (id, token, data, email, phone, created) VALUES (?, ?, ?, ?, ?, ?)",
            [id, token, JSON.stringify(entry), email, phone, Date.now()]);
        }
        const row = await one("SELECT * FROM entries WHERE id = ?", [id]);
        const out = await result(row);
        allMatches(row.id, entry).then((m) => alertTwins(row.id, m)).catch((e) => console.error("alerts:", e.message)); // in the background
        return send(res, 200, out);
      }

      const m = url.pathname.match(/^\/api\/entry\/([\w-]+)$/);
      if (m) {
        const row = await ownEntry(m[1], url.searchParams.get("t"));
        if (!row) return send(res, 404, { error: "Entry not found." });
        if (req.method === "GET") return send(res, 200, await result(row));
        if (req.method === "DELETE") {
          await q("DELETE FROM entries WHERE id = ?", [row.id]);
          await q("DELETE FROM notified WHERE who = ? OR about = ?", [row.id, row.id]);
          return send(res, 200, { ok: true });
        }
      }
      if (req.method === "POST" && url.pathname === "/api/extract") {
        const text = String((await readBody(req)).text || "").slice(0, 4000);
        if (!text.trim()) return send(res, 400, { error: "No text" });
        try {
          const out = await extractFields(text);
          return out ? send(res, 200, out) : send(res, 503, { error: "AI reading is off" });
        } catch (e) {
          console.error("extract:", e.message);
          return send(res, 502, { error: "AI reading failed" });
        }
      }
      if (url.pathname === "/api/stats") return send(res, 200, { total: await count() });
      if (url.pathname === "/api/health") return send(res, 200, { ok: true });
      return send(res, 404, { error: "Not found" });
    }

    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Method not allowed" });
    if (url.pathname === "/robots.txt") return sendBody(req, res, 200, TYPES[".txt"], Buffer.from(ROBOTS()), "public, max-age=86400");
    if (url.pathname === "/sitemap.xml") return sendBody(req, res, 200, TYPES[".xml"], Buffer.from(SITEMAP()), "public, max-age=86400");
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return sendBody(req, res, 200, TYPES[".html"], Buffer.from(fillSiteUrl(fs.readFileSync(INDEX, "utf8"))), "no-cache");
    }
    const p = path.normalize(path.join(PUBLIC, decodeURIComponent(url.pathname)));
    if (!p.startsWith(PUBLIC + path.sep)) return send(res, 403, { error: "Forbidden" });
    if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) {
      return sendBody(req, res, 404, TYPES[".html"], Buffer.from(NOT_FOUND), "no-cache");
    }
    const ext = path.extname(p);
    const cache = [".png", ".svg", ".ico"].includes(ext) ? "public, max-age=604800" : "public, max-age=3600";
    return sendBody(req, res, 200, TYPES[ext] || "application/octet-stream", fs.readFileSync(p), cache);
  } catch (e) {
    const dbDown = /^Database error|fetch failed/.test(e.message || "");
    if (dbDown) console.error(e.message);
    send(res, dbDown ? 503 : 400, { error: dbDown ? "The site can't reach its database right now. Try again in a minute." : e.message || "Something went wrong" });
  }
});

if (require.main === module) server.listen(PORT, () => console.log(`Audio Twin Finder running on ${PUBLIC_URL}`));
module.exports = { compare, readEntry, normSocials, normPhone };
