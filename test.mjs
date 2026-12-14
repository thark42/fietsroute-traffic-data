// node test.mjs — checks on made-up feed records.
import assert from "node:assert/strict";
import { bridgeNotices, cleanText, linesOf, parseBridgeOpening, parseSituation, timesOf } from "./build.mjs";
import { barrierCode, barriersOf, bridgesOf } from "./osm.mjs";

assert.equal(cleanText("Bel 06-12345678 of mail jan@example.nl &amp; wacht"), "Bel of mail & wacht");
assert.equal(cleanText("tel 070 123 45 67, +31 6 1234 5678."), "tel ,");
assert.equal(cleanText("Open 14-12-2026 van 08:00 tot 12:00 uur"), "Open 14-12-2026 van 08:00 tot 12:00 uur");
assert.deepEqual(linesOf("<loc:posList>52.07 4.30 52.08 4.31</loc:posList>"), [[[4.3, 52.07], [4.31, 52.08]]]);

const iso = (s) => new Date(s * 1000).toISOString();
const T0 = 1_800_000_000, DAY = 86400;
const period = (a, b) => `<com:validPeriod><com:startOfPeriod>${iso(a)}</com:startOfPeriod><com:endOfPeriod>${iso(b)}</com:endOfPeriod></com:validPeriod>`;
assert.deepEqual(timesOf(period(T0 - 100, T0 - 50) + period(T0 + 10, T0 + 20) + period(T0 + 99 * DAY, T0 + 100 * DAY), T0, T0 + 14 * DAY), [[T0 + 10, T0 + 20]]);

const note = (t, type) => `<sit:generalPublicComment><sit:comment><com:values><com:value lang="nl">${t}</com:value></com:values></sit:comment><sit:commentType>${type}</sit:commentType></sit:generalPublicComment>`;
const rec = (type, body) => `<sit:situationRecord xsi:type="sit:${type}" id="r" version="1">${period(T0, T0 + DAY)}${body}</sit:situationRecord>`;
const closure = (vehicle, line = "52.07 4.30 52.08 4.31") =>
  rec("RoadOrCarriagewayOrLaneManagement", `${vehicle ? `<com:vehicleType>${vehicle}</com:vehicleType>` : ""}<loc:posList>${line}</loc:posList><sit:roadOrCarriagewayOrLaneManagementType>carriagewayClosures</sit:roadOrCarriagewayOrLaneManagementType>`);
const works = rec("MaintenanceWorks", `<sit:source><com:sourceName><com:values><com:value lang="nl">Gemeente Test</com:value></com:values></com:sourceName></sit:source>
<sit:causeDescription><com:values><com:value lang="nl">Kabels / Leidingen, fase 2</com:value></com:values></sit:causeDescription>` +
  note("Grote Markt Den Haag Kabels / Leidingen fase 2 (123)", "internalNote") + note("Weg dicht in beide richtingen", "warning") + note("omgevingsmanager Jan Test", "other") + note("Omleiding fietsers", "other"));
const sit = (id, ...r) => `<sit:situation id="${id}">${r.join("")}</sit:situation>`;
const p = (...a) => parseSituation(sit("NDW03_1", ...a), T0, T0 + DAY);

const n = p(works, closure("bicycle"), closure(""), closure("lorry"));
assert.equal(n.place, "Grote Markt Den Haag");
assert.equal(n.what, "Cables and pipes");
assert.equal(n.effect, "Road closed in both directions");
assert.equal(n.by, "Gemeente Test");
assert.deepEqual(n.notes, ["fase 2", "Detour for cyclists"]);
assert.deepEqual(n.closures.map((c) => c.bike), ["closed", "maybe"]);
assert.equal(p(works, closure("lorry")), null, "closed for lorries only");
assert.equal(p(works, closure("bicycle", "51.0 5.5 51.1 5.6")), null, "outside the area");
assert.equal(parseSituation(sit("RWS01_1", works, closure("")), T0, T0 + DAY), null, "motorway works");
const at = "<loc:latitude>52.07</loc:latitude><loc:longitude>4.3</loc:longitude>";
const race = (effect) => rec("PublicEvent", `${at}<sit:publicEventType>bicycleRace</sit:publicEventType>${note(effect, "warning")}`);
assert.equal(p(race("Weg dicht in beide richtingen")).eventType, "bicycleRace");
assert.deepEqual(p(race("Weg dicht in beide richtingen")).at, [4.3, 52.07]);
assert.equal(p(race("Geen gevolgen voor verkeer")), null, "event without effect");
// Works restricting cyclists and pedestrians, without a closure for them: a point.
const slow = (effect, where = at) => rec("MaintenanceWorks", `${where}` + note("Laan Test Den Haag Kabels / Leidingen (9)", "internalNote") + note(effect, "warning"));
const r = p(slow("Beperking voor langzaam verkeer"));
assert.equal(r.restriction, true);
assert.deepEqual(r.at, [4.3, 52.07]);
assert.deepEqual(r.closures, []);
assert.equal(r.effect, "Restrictions for cyclists and pedestrians");
assert.equal(p(slow("Snelheidsbeperking")), null, "other effects without a closure");
assert.equal(p(slow("Beperking voor langzaam verkeer", "<loc:latitude>51.0</loc:latitude><loc:longitude>5.5</loc:longitude>")), null, "outside the area");
assert.equal(p(works, closure("bicycle")).restriction, undefined, "a closure is not a restriction");
// Bridge openings
const opening = (a, b, lat = 52.07, code = "NLX1") => `<sit:situation id="BMS01_${code}_${a}"><com:overallStartTime>${iso(a)}</com:overallStartTime>${b ? `<com:overallEndTime>${iso(b)}</com:overallEndTime>` : ""}<loc:externalLocationCode>${code}</loc:externalLocationCode><loc:latitude>${lat}</loc:latitude><loc:longitude>4.3</loc:longitude></sit:situation>`;
const o1 = parseBridgeOpening(opening(T0 + 100, T0 + 460), T0, T0 + DAY);
assert.deepEqual(o1, { code: "NLX1", at: [4.3, 52.07], period: [T0 + 100, T0 + 460] });
assert.equal(parseBridgeOpening(opening(T0 + 100, null), T0, T0 + DAY), null, "going on now, no end");
assert.equal(parseBridgeOpening(opening(T0 + 100, T0 + 460, 51.0), T0, T0 + DAY), null, "outside the area");
assert.equal(parseBridgeOpening(opening(T0 - 900, T0 - 600), T0, T0 + DAY), null, "past");
const o2 = parseBridgeOpening(opening(T0 + 50, T0 + 300), T0, T0 + DAY);
const bn = bridgeNotices([o1, o2], [{ line: [[4.3005, 52.0701]], name: "Testbrug" }, { line: [[4.3, 52.07]] }]);
assert.equal(bn.length, 1);
assert.deepEqual(bn[0], { id: "bridge:NLX1", kind: "bridge", place: "Testbrug", by: "", times: [[T0 + 50, T0 + 300], [T0 + 100, T0 + 460]], closures: [], at: [4.3, 52.07] });
assert.equal(bridgeNotices([o1], [{ line: [[4.31, 52.07]], name: "Far" }])[0].place, "", "no OSM bridge near");

// OSM files
assert.deepEqual(["single", "double", "diagonal", "tilted", "triple", "swing", undefined].map(barrierCode), ["s", "d", "d", "d", "t", "u", "u"]);
assert.deepEqual(barriersOf([{ type: "node", lon: 4.3000001, lat: 52.07, tags: { cycle_barrier: "double" } }, { type: "way" }]), [[4.3, 52.07, "d"]]);
assert.deepEqual(bridgesOf([
  { type: "way", tags: { highway: "cycleway", "bridge:movable": "bascule", "bridge:name": "Testbrug" }, geometry: [{ lon: 4.3, lat: 52.07 }, { lon: 4.3001, lat: 52.0701 }] },
  { type: "way", tags: { railway: "rail", "bridge:movable": "swing" }, geometry: [{ lon: 4.3, lat: 52.07 }, { lon: 4.31, lat: 52.07 }] },
]), [{ line: [[4.3, 52.07], [4.3001, 52.0701]], movable: "bascule", name: "Testbrug" }]);
console.log("all checks passed");
