// Turns OCR text from a Wrapped "Audio Twin" screenshot into fields.
// Works in the browser (window.TwinParse) and in Node (require) for tests.
(function (root) {
  const SIGNS = ["Aries","Taurus","Gemini","Cancer","Leo","Virgo","Libra","Scorpio","Sagittarius","Capricorn","Aquarius","Pisces"];
  const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

  const tidy = (s) => String(s || "").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  const stripJunk = (s) => tidy(s).replace(/[^\p{L}\p{N},.' -]/gu, "").replace(/\s+[.,:;]*$/, "").replace(/\s{2,}/g, " ").trim();

  function parseTwin(text) {
    const lines = text.split(/\n+/).map(tidy).filter(Boolean);
    const flat = tidy(text);
    const out = {};

    // Location: the line after "Located close to:" (or the rest of that same line)
    const i = lines.findIndex((l) => /close\s*to/i.test(l));
    if (i >= 0) {
      const same = lines[i].split(/close\s*to:?/i)[1];
      const loc = stripJunk(same && same.length > 2 ? same : lines[i + 1]);
      if (loc) out.place = loc;
    }
    const age = flat.match(/\bAge\b[^0-9]{0,40}?\b(1[3-9]|[2-9]\d)\b/i);
    if (age) out.age = age[1];
    const sign = SIGNS.find((s) => new RegExp("\\b" + s + "\\b", "i").test(flat));
    if (sign) out.sign = sign;
    const time = flat.match(/\b(late\s*night|morning|afternoon|evening|night)\b/i);
    if (time) out.time = /night/i.test(time[1]) ? "Late night" : time[1][0].toUpperCase() + time[1].slice(1).toLowerCase();
    const joined = flat.match(new RegExp("\\b(" + MONTHS.join("|") + ")\\b\\s*(20\\d{2}|19\\d{2})", "i"));
    if (joined) { out.joinedMonth = MONTHS.find((m) => m.toLowerCase() === joined[1].toLowerCase()); out.joinedYear = joined[2]; }
    return out;
  }

  function parseConn(text) {
    const flat = tidy(text);
    const out = {};
    const shared = flat.match(/\b(\d{1,3})\s+of\s+our\s+top\s+artists/i);
    if (shared) out.shared = shared[1];
    const song = flat.match(/played\s+(.+?)\s+by\s+(.+?)\s+more\s+than/i);
    if (song) { out.song = stripJunk(song[1]); out.songArtist = stripJunk(song[2]); }
    const jump = flat.match(/from\s+(.+?)\s+to\s+(.+?)\s+without/i);
    if (jump) { out.artistA = stripJunk(jump[1]); out.artistB = stripJunk(jump[2]); }
    return out;
  }

  function parse(text) {
    const t = String(text || "");
    if (/close\s*to|audio\s*twin|star\s*sign|joined\s*spotify/i.test(t)) return { kind: "twin", fields: parseTwin(t) };
    if (/connected|top\s+artists|we\s+each\s+played|jump\s+from/i.test(t)) return { kind: "conn", fields: parseConn(t) };
    return { kind: "unknown", fields: {} };
  }

  const api = { parse, parseTwin, parseConn, SIGNS, MONTHS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.TwinParse = api;
})(this);
