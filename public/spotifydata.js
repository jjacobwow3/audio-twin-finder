// Reads the Spotify join date from a "Download your data" export, entirely on the device.
// Accepts the .zip Spotify emails, or Userdata.json taken out of it.
// The join date is the "creationTime" field (YYYY-MM-DD) in Userdata.json.
// No libraries: unzips with the browser's built-in DecompressionStream.
(function (root) {
  const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

  // Pull the date out of Userdata.json text.
  function joinFromJson(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error("That file isn't valid JSON."); }
    const raw = data.creationTime || data.creation_time || data.createdAt || data.created;
    const m = String(raw || "").match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/);
    if (!m) throw new Error("No join date (creationTime) in that file. Make sure it's Userdata.json.");
    const month = +m[2];
    if (month < 1 || month > 12) throw new Error("The join date in that file looks wrong.");
    return { year: m[1], month: MONTHS[month - 1], date: m[0] };
  }

  async function inflateRaw(bytes) {
    const ds = new DecompressionStream("deflate-raw");
    const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
    return new Uint8Array(await out.arrayBuffer());
  }

  // Minimal zip reader: find Userdata.json in the central directory and extract only it.
  async function userdataFromZip(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("That doesn't look like a zip file.");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let n = 0; n < count && p + 46 <= u8.length; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      if (/(^|\/)userdata\.json$/i.test(name)) {
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const body = u8.subarray(start, start + size);
        if (method === 0) return dec.decode(body);
        if (method === 8) return dec.decode(await inflateRaw(body));
        throw new Error("That zip uses a compression type we can't read. Unzip it and upload Userdata.json instead.");
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error("No Userdata.json in that zip. Make sure it's the Account data download.");
  }

  async function readJoinDate(file) {
    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    const isZip = head[0] === 0x50 && head[1] === 0x4b;
    const text = isZip ? await userdataFromZip(buf) : new TextDecoder().decode(buf);
    return joinFromJson(text);
  }

  const api = { readJoinDate, joinFromJson };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.SpotifyData = api;
})(this);
