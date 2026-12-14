#!/usr/bin/env node
// Builds two small files from OpenStreetMap (OpenStreetMap contributors,
// ODbL) via Overpass, for the area of the closures:
//   cycle-barriers.json  bike barriers (barrier=cycle_barrier) with their kind
//   bridges.json         movable bridges on roads and paths (bridge:movable=*)
//
// Usage: node osm.mjs <outDir> [OVERPASS_URL]. Node 20+, no dependencies.
// Barrier rows: [lon, lat, kind code]: s single, d double (also diagonal,
// tilted), t triple, u unknown. Bridge rows: { line: [[lon, lat], ...],
// movable, name? }.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** [w, s, e, n]: the closures area plus the barriers' former bundled area. */
export const AREA = [4.1, 51.79, 4.67, 52.25];
const MIN_BARRIERS = 500;

/** OSM cycle_barrier=* to a kind code (s, d, t, u). */
export function barrierCode(v) {
  if (v === "single") return "s";
  if (v === "double" || v === "diagonal" || v === "tilted") return "d";
  if (v === "triple") return "t";
  return "u";
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;

export function barriersOf(elements) {
  return elements
    .filter((x) => x.type === "node" && Number.isFinite(x.lon) && Number.isFinite(x.lat))
    .map((x) => [r6(x.lon), r6(x.lat), barrierCode(x.tags?.cycle_barrier)])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

export function bridgesOf(elements) {
  return elements
    .filter((x) => x.type === "way" && Array.isArray(x.geometry) && x.geometry.length >= 2 && x.tags?.highway && x.tags["bridge:movable"] !== "no")
    .map((x) => {
      const b = { line: x.geometry.map((p) => [r6(p.lon), r6(p.lat)]), movable: String(x.tags["bridge:movable"]) };
      const name = x.tags["bridge:name"] ?? x.tags.name;
      if (name) b.name = name;
      return b;
    })
    .sort((a, b) => a.line[0][0] - b.line[0][0] || a.line[0][1] - b.line[0][1]);
}

const SERVERS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

async function ask(url, query) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "fietsroute-traffic-data" },
    body: "data=" + encodeURIComponent(query),
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  // A busy server can answer 200 with an HTML error page, or JSON with a runtime error.
  const json = JSON.parse(body);
  if (typeof json.remark === "string" && /error/i.test(json.remark)) throw new Error(json.remark.slice(0, 200));
  return json.elements ?? [];
}

/** Each server in turn, twice round, with a pause between tries. */
async function overpass(urls, query) {
  let last;
  for (let round = 0; round < 2; round++)
    for (const url of urls) {
      try {
        return await ask(url, query);
      } catch (e) {
        last = e;
        console.log(`${new URL(url).host}: ${e.message.slice(0, 200)}`);
        await new Promise((r) => setTimeout(r, 15_000));
      }
    }
  throw new Error(`Overpass: no server answered (${last?.message})`);
}

async function main() {
  const [dir, url] = process.argv.slice(2);
  const urls = url ? [url] : SERVERS;
  if (!dir) throw new Error("usage: node osm.mjs <outDir> [OVERPASS_URL]");
  const [w, s, e, n] = AREA;
  const box = `(${s},${w},${n},${e})`;
  const day = new Date().toISOString().slice(0, 10);
  const barriers = barriersOf(await overpass(urls, `[out:json][timeout:180];node["barrier"="cycle_barrier"]${box};out;`));
  // Better to keep the previous file than to publish a broken one.
  if (barriers.length < MIN_BARRIERS) throw new Error(`only ${barriers.length} barriers`);
  const bridges = bridgesOf(await overpass(urls, `[out:json][timeout:180];way["bridge:movable"]["highway"]${box};out tags geom;`));
  const source = (what) => `OpenStreetMap contributors (ODbL), ${what} via Overpass, ${day}`;
  writeFileSync(`${dir}/cycle-barriers.json`, JSON.stringify({ source: source("barrier=cycle_barrier"), area: AREA, barriers }) + "\n");
  writeFileSync(`${dir}/bridges.json`, JSON.stringify({ v: 1, source: source("bridge:movable"), area: AREA, bridges }) + "\n");
  console.log(`${barriers.length} barriers, ${bridges.length} movable bridges`);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
