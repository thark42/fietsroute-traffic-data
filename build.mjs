#!/usr/bin/env node
// Cuts the national NDW roadworks and events feed (DATEX II v3, ~14 MB
// gzipped, ~175 MB of XML) down to what matters to cyclists in the
// Haaglanden area, for the next DAYS days.
//
// Usage: node build.mjs <out.json> [feed.xml.gz]
// Without a feed file it is downloaded. Node 20+, no dependencies.
//
// Kept: carriageway closures that apply to bicycles ("closed") or that do
// not say whom they apply to ("maybe": the feed does not tell "cars only"
// from "everyone"), with the bicycle detours; and public events with an
// effect on traffic; and works marked "restriction for cyclists and
// pedestrians" (a point, restriction: true); and planned bridge openings
// (kind "bridge", one notice per bridge with a period per opening, from
// the openings feed). Closures for other vehicles only, and motorway works
// of Rijkswaterstaat, are left out. Phone numbers and e-mail addresses in
// the notes are removed, and notes naming a contact person are dropped.
import { createReadStream, writeFileSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

export const FEED = "https://opendata.ndw.nu/planningsfeed_wegwerkzaamheden_en_evenementen.xml.gz";
export const BRIDGE_FEED = "https://opendata.ndw.nu/planningsfeed_brugopeningen.xml.gz";
/** Movable bridges from OpenStreetMap (osm.mjs), for the names of bridges in the openings feed. */
export const OSM_BRIDGES = "https://raw.githubusercontent.com/thark42/fietsroute-traffic-data/osm/bridges.json";
/** An OSM bridge this close to an NDW bridge point gives it its name. */
const BRIDGE_NAME_M = 150;
/** [minLon, minLat, maxLon, maxLat] */
export const AREA = [4.1, 51.9, 4.6, 52.25];
export const DAYS = 14;
const SIMPLIFY_M = 2;
const MAX_FEED_AGE_H = 24;
const MIN_NOTICES = 20;
const NO_EFFECT = "Geen gevolgen voor verkeer";
const RESTRICTION_EFFECT = "Beperking voor langzaam verkeer";

/** The feed's fixed phrases in English. Other text stays Dutch, in notes. */
export const EFFECTS = {
  "Weg dicht in beide richtingen": "Road closed in both directions",
  "Weg dicht in een richting": "Road closed in one direction",
  "Beperking voor langzaam verkeer": "Restrictions for cyclists and pedestrians",
  "Verminderd aantal rijstroken beschikbaar": "Fewer lanes open",
  Snelheidsbeperking: "Lower speed limit",
};
export const WORKS = {
  "Kabels / Leidingen": "Cables and pipes",
  "Kabels en leidingen": "Cables and pipes",
  "Leggen van kabels en leidingen": "Laying cables and pipes",
  "Herinrichting / onderhoud van": "Redesign or maintenance",
  Herinrichting: "Redesign",
  "Bouw/Takel": "Construction or lifting work",
  Bouwactiviteiten: "Construction",
  "Asfaltering / wegverharding": "Road surfacing",
  Asfalteringswerkzaamheden: "Asphalt work",
  Rioleringswerkzaamheden: "Sewer work",
  Riolering: "Sewer work",
  "Vervanging riool": "Sewer replacement",
  "Objecten in de openbare ruimte": "Objects in the street",
  "Klein onderhoud wegen": "Minor road maintenance",
  "Bruggen en Tunnels (kunstwerken)": "Bridge or tunnel work",
  "Aanleg van": "New construction",
  Wegwerkzaamheden: "Roadworks",
  "Kappen / Snoeien": "Tree felling or pruning",
  "Berm onderhoud": "Verge maintenance",
  "Onderhoud bermen": "Verge maintenance",
  "Kleine opbrekingen": "Small excavations",
  Reparatiewerkzaamheden: "Repairs",
  Installatiewerkzaamheden: "Installation work",
  "Openbare verlichting": "Street lighting",
  Sloopwerkzaamheden: "Demolition",
  Verkeersregelinstallaties: "Traffic light work",
  Boringen: "Drilling",
  "Onderhoud voetpaden": "Footpath maintenance",
  Wegmarkering: "Road marking",
  Markt: "Market",
  Festival: "Festival",
  Braderie: "Street fair",
  Sportevenement: "Sports event",
  Voetbalwedstrijd: "Football match",
  Kermis: "Funfair",
  Concert: "Concert",
  Wielerronde: "Cycling race",
  Overig: "Other",
  Overige: "Other",
};
const NOTES = [
  [/^(afsluiting|afgesloten|beperking) fietspad$|^fietspad ?(afsluiting|afgesloten|dicht)$/i, "Cycle path closed"],
  [/^(afgesloten fietspad en voetpad|fiets ?-?( en)? ?voetpad afgesloten)$/i, "Cycle path and footpath closed"],
  [/^(fiets ?omleiding|omleiding fiets(ers)?)( \d+)?$/i, "Detour for cyclists"],
];
/** Notes that only restate the form, or name a contact person, are dropped. */
const DROP_NOTE = /^((beperking|omleiding|afsluiting)\s*\w{0,2}|\w)$|(^|\W)nvt$|\.pdf$|omgevingsmanager|contactpersoon|uitvoerder|bereikbaar|\btel(efoon)?\b|\b(dhr|mevr|mw)\b|contact opnemen/i;
const all = (s, re) => [...s.matchAll(re)].map((m) => m[1]);
const one = (s, re) => s.match(re)?.[1];
const unescape = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&");

/** One line of plain text without phone numbers and e-mail addresses. */
export function cleanText(s) {
  return unescape(s)
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "")
    .replace(/(?<![\d.,])(\+|00)31[\s().-]*(0[\s().-]*)?([1-9][\s().-]*){1}(\d[\s().-]*){7,8}/g, " ")
    .replace(/(?<![\d.,-])0[1-9](?:[\s().-]*\d){8}(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const r5 = (v) => Math.round(v * 1e5) / 1e5;
function simplify(p, tol) {
  if (p.length <= 2) return p;
  const kx = 111320 * Math.cos((p[0][1] * Math.PI) / 180), ky = 110540;
  const [a, b] = [p[0], p[p.length - 1]];
  const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky, l2 = dx * dx + dy * dy;
  let best = -1, bi = 0;
  for (let i = 1; i < p.length - 1; i++) {
    const x = (p[i][0] - a[0]) * kx, y = (p[i][1] - a[1]) * ky;
    const t = l2 ? Math.max(0, Math.min(1, (x * dx + y * dy) / l2)) : 0;
    const d = Math.hypot(x - t * dx, y - t * dy);
    if (d > best) { best = d; bi = i; }
  }
  if (best <= tol) return [a, b];
  return [...simplify(p.slice(0, bi + 1), tol).slice(0, -1), ...simplify(p.slice(bi), tol)];
}
/** [lon, lat][] per posList ("lat lon lat lon ..."). */
export function linesOf(xml) {
  return all(xml, /<loc:posList>([^<]*)<\/loc:posList>/g)
    .map((t) => {
      const v = t.trim().split(/\s+/).map(Number);
      const pts = [];
      for (let i = 0; i + 1 < v.length; i += 2) if (Number.isFinite(v[i]) && Number.isFinite(v[i + 1])) pts.push([v[i + 1], v[i]]);
      return simplify(pts, SIMPLIFY_M).map(([x, y]) => [r5(x), r5(y)]);
    })
    .filter((l) => l.length >= 2);
}
const inArea = ([x, y]) => x >= AREA[0] && x <= AREA[2] && y >= AREA[1] && y <= AREA[3];

const sec = (iso) => Math.floor(Date.parse(iso) / 1000);
/** Periods [start, end] (unix s; end null = open) that touch [from, to]. */
export function timesOf(xml, from, to) {
  let p = [...xml.matchAll(/<com:validPeriod>(.*?)<\/com:validPeriod>/gs)].map((m) => [
    one(m[1], /<com:startOfPeriod>([^<]*)/), one(m[1], /<com:endOfPeriod>([^<]*)/)]);
  if (p.length === 0) p = [[one(xml, /<com:overallStartTime>([^<]*)/), one(xml, /<com:overallEndTime>([^<]*)/)]];
  return p
    .filter(([s]) => s)
    .map(([s, e]) => [sec(s), e ? sec(e) : null])
    .filter(([s, e]) => Number.isFinite(s) && s <= to && (e === null || e >= from))
    .sort((a, b) => a[0] - b[0]);
}

/** Comments by commentType. */
function comments(xml, type) {
  return [...xml.matchAll(/<sit:generalPublicComment>(.*?)<\/sit:generalPublicComment>/gs)]
    .filter((m) => one(m[1], /<sit:commentType>([^<]*)/) === type)
    .map((m) => cleanText(one(m[1], /<com:value(?: [^>]*)?>([^<]*)/) ?? ""))
    .filter(Boolean);
}

/** The notice of one <sit:situation>, or null when it does not matter to cyclists here and now. */
export function parseSituation(xml, from, to) {
  const id = one(xml, /<sit:situation id="([^"]+)"/) ?? one(xml, /id="([^"]+)"/);
  if (!id) return null;
  const records = [...xml.matchAll(/<sit:situationRecord xsi:type="sit:(\w+)"[^>]*>(.*?)<\/sit:situationRecord>/gs)].map((m) => ({ type: m[1], xml: m[2] }));
  if (records.length === 0) return null;
  const main = records.find((r) => r.type === "PublicEvent") ?? records.find((r) => /Works$/.test(r.type)) ?? records[0];
  const event = main.type === "PublicEvent";
  const closures = [];
  const detours = [];
  for (const r of records) {
    if (one(r.xml, /<sit:operatorActionStatus>([^<]*)/) === "requested") continue;
    const vehicles = all(r.xml, /<com:vehicleType>([^<]*)/g);
    const bike = vehicles.includes("bicycle");
    const times = timesOf(r.xml, from, to);
    if (times.length === 0) continue;
    if (r.type === "ReroutingManagement" && bike) detours.push(...linesOf(r.xml).filter((l) => l.some(inArea)));
    if (r.type !== "RoadOrCarriagewayOrLaneManagement") continue;
    if (!/<sit:roadOrCarriagewayOrLaneManagementType>carriagewayClosures</.test(r.xml)) continue;
    if (!bike && (vehicles.length > 0 || id.startsWith("RWS") || /SlipRoad<|connectingCarriageway</.test(r.xml))) continue;
    for (const line of linesOf(r.xml)) if (line.some(inArea)) closures.push({ bike: bike ? "closed" : "maybe", line, times });
  }
  const effect = comments(main.xml, "warning")[0];
  const times = timesOf(main.xml, from, to);
  const at = [Number(one(main.xml, /<loc:longitude>([^<]*)/)), Number(one(main.xml, /<loc:latitude>([^<]*)/))].map(r5);
  const point = at.every(Number.isFinite) && inArea(at) ? at : undefined;
  // Works that the road authority marked as restricting cyclists and pedestrians
  // without closing a stretch for them: kept as a point (where the works are).
  const restriction = !event && closures.length === 0 && effect === RESTRICTION_EFFECT && times.length > 0 && !!point;
  if (closures.length === 0 && !restriction && !(event && times.length > 0 && point && effect && effect !== NO_EFFECT)) return null;
  // Title: "<street and town> <kind of work> <details>"; cause: "<kind of work>, <details>".
  const title = (comments(main.xml, "internalNote")[0] ?? "").replace(/\s*\(\d+\)$/, "");
  const cause = cleanText(one(main.xml, /<sit:causeDescription>.*?<com:value(?: [^>]*)?>([^<]*)/s) ?? "");
  const kindNl = Object.keys(WORKS).filter((k) => cause === k || cause.startsWith(`${k},`)).sort((a, b) => b.length - a.length)[0];
  const cut = kindNl && title ? title.indexOf(` ${kindNl}`) : -1;
  const place = cut > 0 ? title.slice(0, cut) : title;
  const details = kindNl ? cause.slice(kindNl.length).replace(/^,\s*/, "") : cause;
  const out = {
    id,
    kind: event ? "event" : "works",
    place,
    by: cleanText(one(main.xml, /<sit:source>.*?<com:value(?: [^>]*)?>([^<]*)/s) ?? ""),
    times: times.length > 0 ? times : closures[0].times,
    closures,
  };
  const what = kindNl ? WORKS[kindNl] : undefined;
  if (what && what !== "Other") out.what = what;
  const eventType = event ? one(main.xml, /<sit:publicEventType>([^<]*)/) : undefined;
  if (eventType && eventType !== "other") out.eventType = eventType;
  if (effect && EFFECTS[effect]) out.effect = EFFECTS[effect];
  const raw = [details, effect && effect !== NO_EFFECT && !EFFECTS[effect] ? effect : "", ...records.flatMap((r) => comments(r.xml, "other"))]
    .map((n) => n.replace(/^(beperking|omleiding|afsluiting)\s*\d+\s*:\s*/i, ""));
  const notes = [...new Set(raw.filter((n) => n.length > 2 && n !== place && !DROP_NOTE.test(n)).map((n) => NOTES.find(([re]) => re.test(n))?.[1] ?? n))];
  if (notes.length > 0) out.notes = notes.slice(0, 4).map((n) => (n.length > 400 ? `${n.slice(0, 397)}...` : n));
  if (point) out.at = point;
  if (restriction) out.restriction = true;
  if (detours.length > 0) out.detours = detours;
  return out;
}

const metres = (a, b) => Math.hypot((a[0] - b[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180), (a[1] - b[1]) * 110540);

/**
 * Planned openings of one bridge situation: { code, at, period } when in the
 * area and between from and to; null otherwise. Openings without an end
 * (going on now) are left out: the file is two hours old by the time it is read.
 */
export function parseBridgeOpening(xml, from, to) {
  const lat = Number(one(xml, /<loc:latitude>([^<]*)/));
  const lon = Number(one(xml, /<loc:longitude>([^<]*)/));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lon < AREA[0] || lon > AREA[2] || lat < AREA[1] || lat > AREA[3]) return null;
  const s = sec(one(xml, /<com:overallStartTime>([^<]*)/) ?? "");
  const e = sec(one(xml, /<com:overallEndTime>([^<]*)/) ?? "");
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < from || s > to) return null;
  const code = one(xml, /<loc:externalLocationCode>([^<]*)/) ?? `${lon.toFixed(5)},${lat.toFixed(5)}`;
  return { code, at: [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6], period: [s, e] };
}

/** One notice per bridge, named after the nearest named OSM movable bridge within BRIDGE_NAME_M. */
export function bridgeNotices(openings, osmBridges = []) {
  const by = new Map();
  for (const o of openings) {
    const b = by.get(o.code) ?? { code: o.code, at: o.at, times: [] };
    b.times.push(o.period);
    by.set(o.code, b);
  }
  return [...by.values()].map((b) => {
    let name = "", best = BRIDGE_NAME_M;
    for (const ob of osmBridges)
      for (const p of ob.name ? ob.line : []) {
        const d = metres(b.at, p);
        if (d < best) [best, name] = [d, ob.name];
      }
    return { id: `bridge:${b.code}`, kind: "bridge", place: name, by: "", times: b.times.sort((x, y) => x[0] - y[0]), closures: [], at: b.at };
  });
}

/** Calls fn with the XML of each situation; returns the feed's publication time. */
export async function eachSituation(stream, fn) {
  let buf = "", published;
  const dec = new TextDecoder();
  const END = "</sit:situation>";
  for await (const chunk of stream) {
    buf += dec.decode(chunk, { stream: true });
    published ??= one(buf, /<com:publicationTime>([^<]*)/);
    let at = 0, e;
    while ((e = buf.indexOf(END, at)) >= 0) {
      const s = buf.indexOf("<sit:situation id=", at);
      if (s >= 0 && s < e) fn(buf.slice(s, e + END.length));
      at = e + END.length;
    }
    if (at > 0) buf = buf.slice(at);
  }
  return published;
}

async function main() {
  const [out, file] = process.argv.slice(2);
  if (!out) throw new Error("usage: node build.mjs <out.json> [feed.xml.gz]");
  let src;
  if (file) src = createReadStream(file);
  else {
    const res = await fetch(FEED);
    if (!res.ok) throw new Error(`feed: HTTP ${res.status}`);
    src = Readable.fromWeb(res.body);
  }
  const now = Math.floor(Date.now() / 1000);
  const notices = [];
  let seen = 0;
  const gunzip = createGunzip();
  src.on("error", (e) => gunzip.destroy(e));
  const published = await eachSituation(src.pipe(gunzip), (xml) => {
    seen++;
    const n = parseSituation(xml, now, now + DAYS * 86400);
    if (n) notices.push(n);
  });
  // Better to keep the previous file than to publish an empty or old one.
  if (!published || (now - sec(published)) / 3600 > MAX_FEED_AGE_H) throw new Error(`feed is old: ${published}`);
  if (notices.length < MIN_NOTICES) throw new Error(`only ${notices.length} notices of ${seen} situations`);
  // Bridge openings: optional, a failure leaves them out.
  try {
    const openings = [];
    const res = await fetch(BRIDGE_FEED);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await eachSituation(Readable.fromWeb(res.body).pipe(createGunzip()), (xml) => {
      const o = parseBridgeOpening(xml, now, now + DAYS * 86400);
      if (o) openings.push(o);
    });
    let osm = [];
    try {
      const r = await fetch(OSM_BRIDGES);
      if (r.ok) osm = (await r.json()).bridges ?? [];
    } catch {}
    notices.push(...bridgeNotices(openings, osm));
  } catch (e) {
    console.log(`bridge openings left out: ${e.message}`);
  }
  notices.sort((a, b) => a.id.localeCompare(b.id));
  const json = JSON.stringify({
    v: 1, source: "NDW open data (CC0)", published: sec(published), generated: now, area: AREA, days: DAYS, notices,
  });
  writeFileSync(out, json + "\n");
  const count = (b) => notices.filter((n) => n.closures.some((c) => c.bike === b)).length;
  console.log(`${seen} situations, ${notices.length} kept: ${count("closed")} closed for bikes, ${count("maybe")} unclear, ` +
    `${notices.filter((n) => n.restriction).length} restrictions, ` +
    `${notices.filter((n) => n.kind === "event").length} events, ${notices.filter((n) => n.kind === "bridge").length} bridges with openings; ${json.length} bytes`);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
