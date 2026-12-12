// Offline, pinned Natural Earth input. Preserve every interior vertex and clip
// crossing segments separately so disjoint parts are never joined by a chord.
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const bbox = [101.5, 24.5, 109.5, 30.5];
const sha256 = 'bb854a900ecbd3b408df46d5e16e3e0f974ba55993f9d8b5c26e855273c0905a';
const source = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_rivers_lake_centerlines.geojson';

export function clipLine(line, box = bbox) {
  const parts = [];
  let previous;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    let lo = 0, hi = 1;
    for (let j = 0; j < 2; j++) {
      const delta = b[j] - a[j];
      if (!delta) {
        if (a[j] < box[j] || a[j] > box[j+2]) hi = -1;
        continue;
      }
      const t0 = (box[j] - a[j]) / delta, t1 = (box[j+2] - a[j]) / delta;
      lo = Math.max(lo, Math.min(t0, t1));
      hi = Math.min(hi, Math.max(t0, t1));
    }
    if (hi <= lo) { previous = undefined; continue; }
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const at = t => t === 0 ? a : t === 1 ? b : a.map((x, j) => x + (b[j] - x) * t);
    if (!previous || lo > 0) {
      previous = [at(lo)];
      parts.push(previous);
    }
    previous.push(at(hi));
    if (hi < 1) previous = undefined;
  }
  return parts;
}

export function buildGeoPack(bytes, out) {
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Expected unmodified GeoJSON: ' + source);
  const features = [];
  for (const { geometry, properties } of JSON.parse(bytes).features) {
    const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;
    const coordinates = lines.flatMap(line => clipLine(line));
    if (!coordinates.length) continue;
    const { name, scalerank, ne_id } = properties;
    features.push({ type: 'Feature', properties: { name, rank: scalerank, ne_id }, geometry: { type: 'MultiLineString', coordinates } });
  }
  const rivers = JSON.stringify({ type: 'FeatureCollection', features }) + '\n';
  const pack = {
    id: 'southwest-china', bbox, worldSize: [3840, 2880],
    projection: { kind: 'lcc', lat1: 25, lat2: 30, lon0: 105.5 },
    layers: { rivers: { file: 'rivers.geojson', sha256: createHash('sha256').update(rivers).digest('hex') } },
    attribution: ['Natural Earth 5.1.2, 1:10m rivers and lake centerlines (public domain)'],
    source, sha256, license: 'https://www.naturalearthdata.com/about/terms-of-use/',
    limitations: ['Generalized modern hydrography, not historical survey data. No separate Chishui River feature.'],
  };
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'rivers.geojson'), rivers);
  writeFileSync(join(out, 'pack.json'), JSON.stringify(pack, null, 2) + '\n');
  return features.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/geo/build-geo-pack.mjs <input.geojson> [outputDir]\n' + source);
  const dir = process.argv[3] || fileURLToPath(new URL('../../packages/visual-skills/geo/southwest-china/', import.meta.url));
  console.log('River features:', buildGeoPack(readFileSync(process.argv[2]), dir));
}
