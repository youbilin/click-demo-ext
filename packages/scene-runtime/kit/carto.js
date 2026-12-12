const rad = Math.PI / 180;
const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

export async function loadGeoPack(id) {
  if (id !== 'southwest-china') throw new Error('Unknown built-in geo pack: ' + id);
  const get = async file => {
    const response = await fetch(new URL(`../../geo/${id}/${file}`, import.meta.url));
    if (!response.ok) throw new Error('Cannot load geo layer: ' + file);
    return response.json();
  };
  const [pack, rivers] = await Promise.all([get('pack.json'), get('rivers.geojson')]);
  if (pack.id !== id || rivers.type !== 'FeatureCollection') throw new Error('Invalid geo pack');
  return { ...pack, rivers };
}

// Spherical Lambert conformal conic, northern regional packs. Fit with one
// scale on both axes; include the middle meridian when bounding curved edges.
export function createProjection({ bbox, projection, worldSize }) {
  const [west, south, east, north] = bbox, [w, h] = worldSize;
  const { kind, lat1, lat2, lon0 } = projection;
  if (kind !== 'lcc' || ![...bbox, w, h, lat1, lat2, lon0].every(Number.isFinite) ||
      !(0 < lat1 && lat1 < lat2 && lat2 < 90 && west < east && south < north && south > -90 && north < 90 &&
        west <= lon0 && lon0 <= east && east - west < 90 && w > 0 && h > 0)) throw new Error('Invalid regional LCC parameters');
  const tangent = lat => Math.tan(Math.PI / 4 + rad * lat / 2);
  const n = Math.log(Math.cos(rad * lat1) / Math.cos(rad * lat2)) / Math.log(tangent(lat2) / tangent(lat1));
  function raw([lon, lat]) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) >= 90 || Math.abs(lon) > 180) throw new Error('Invalid lonlat');
    const rho = tangent(lat) ** -n, theta = n * (lon - lon0) * rad;
    return [rho * Math.sin(theta), rho * Math.cos(theta)];
  }
  const left = raw([west, south])[0], right = raw([east, south])[0];
  const top = Math.min(raw([west, north])[1], raw([east, north])[1]), bottom = raw([lon0, south])[1];
  const k = Math.min(w / (right - left), h / (bottom - top));
  const dx = (w - k * (right + left)) / 2, dy = (h - k * (bottom + top)) / 2;
  return {
    toWorld(point) {
      const [x, y] = raw(point);
      return [dx + x * k, dy + y * k];
    },
    toLonLat([u, v]) {
      const x = (u - dx) / k, y = (v - dy) / k;
      return [lon0 + Math.atan2(x, y) / (n * rad), (2 * Math.atan(Math.hypot(x, y) ** (-1/n)) - Math.PI/2) / rad];
    },
  };
}

// Non-uniform Catmull-Rom with centripetal knots and extrapolated endpoints.
function smooth(points) {
  const result = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const b = points[i-1], c = points[i];
    const a = points[i-2] || mix(b,c,-1), d = points[i+1] || mix(c,b,-1);
    const u = Math.sqrt(distance(a,b)), v = u + Math.sqrt(distance(b,c)), w = v + Math.sqrt(distance(c,d));
    for (let j = 1; j < 32; j++) {
      const t = u + (v-u) * j / 32;
      const ab = mix(a,b,t/u), bc = mix(b,c,j/32), cd = mix(c,d,(t-v)/(w-v));
      result.push(mix(mix(ab,bc,t/v), mix(bc,cd,(t-u)/(w-u)), j/32));
    }
    result.push(c);
  }
  return result;
}

export function createRoute({ waypoints, resolve, projection, color = '#a03629', width = 9, smoothing = true }) {
  const points = [];
  for (const waypoint of waypoints) {
    const p = typeof waypoint === 'string' ? resolve(waypoint) : projection.toWorld(waypoint.via);
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) throw new Error('Invalid route point');
    if (!points.length || distance(points.at(-1),p) > 1e-8) points.push([...p]);
  }
  if (points.length < 2) throw new Error('Need two distinct route points');
  const path = smoothing ? smooth(points) : points, lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i-1] + distance(path[i-1], path[i]));
  function sample(progress) {
    if (!Number.isFinite(progress)) throw new Error('Invalid route progress');
    const target = Math.min(1, Math.max(0, progress)) * lengths.at(-1);
    let lo = 0, hi = path.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lengths[mid] < target) lo = mid;
      else hi = mid;
    }
    return { hi, point: mix(path[lo], path[hi], (target - lengths[lo]) / (lengths[hi] - lengths[lo])) };
  }
  return {
    geometry: () => path.map(p => [...p]),
    pointAt: p => sample(p).point,
    draw(ctx, progress) {
      const { hi, point } = sample(progress);
      if (progress <= 0) return;
      ctx.save();
      ctx.lineWidth = width; ctx.lineJoin = ctx.lineCap = 'round'; ctx.strokeStyle = color;
      ctx.beginPath(); ctx.moveTo(...path[0]);
      for (let i = 1; i < hi; i++) ctx.lineTo(...path[i]);
      ctx.lineTo(...point); ctx.stroke(); ctx.restore();
    },
  };
}

export function createCartoStage(canvas, { pack, gazetteer = { places: [] }, paper = '#f3edda' }) {
  const ctx = canvas.getContext('2d'), projection = createProjection(pack);
  const [width, height] = pack.worldSize;
  const places = new Map(), routes = new Map();
  for (const place of gazetteer.places) {
    if (!place.id || places.has(place.id) || place.verified === false) throw new Error('Invalid place: ' + place.id);
    places.set(place.id, projection.toWorld(place.lonlat));
  }
  function resolveTarget(id, timeMs = 0) {
    if (places.has(id)) return [...places.get(id)];
    const route = typeof id === 'string' && id.endsWith('.head') && routes.get(id.slice(0,-5));
    if (route) return route.line.pointAt(route.progress(timeMs));
    throw new Error('Unknown map target: ' + id);
  }
  const rivers = pack.rivers.features.map(({ properties, geometry }) => ({
    ...properties, lines: geometry.coordinates.map(line => line.map(projection.toWorld)),
  }));
  let emphasized = new Set();
  return {
    worldSize: pack.worldSize, projection, resolveTarget,
    rivers({ emphasize = [] } = {}) { emphasized = new Set(emphasize); },
    addRoute(options) {
      const { id, startMs = 0, durationMs } = options;
      if (!id || routes.has(id) || !Number.isFinite(startMs) || !Number.isFinite(durationMs) || durationMs <= 0) throw new Error('Invalid route id or timing');
      const line = createRoute({ ...options, projection, resolve: resolveTarget });
      routes.set(id, { line, progress: time => (time - startMs) / durationMs });
      return line;
    },
    render({ center = [width/2, height/2], zoom = Math.min(canvas.width/width, canvas.height/height) } = {}, timeMs = 0) {
      ctx.save();
      ctx.setTransform(1,0,0,1,0,0);
      ctx.fillStyle = paper; ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.translate(canvas.width/2, canvas.height/2); ctx.scale(zoom,zoom); ctx.translate(-center[0],-center[1]);
      ctx.beginPath(); ctx.rect(0,0,width,height); ctx.clip();
      ctx.lineJoin = ctx.lineCap = 'round';
      for (const river of rivers) {
        const focus = emphasized.has(river.name);
        ctx.strokeStyle = focus ? '#21536c' : '#68919d';
        ctx.lineWidth = (focus ? 3 : Math.max(0.8, 2.2 - river.rank * 0.16)) / zoom;
        ctx.beginPath();
        for (const line of river.lines) {
          ctx.moveTo(...line[0]);
          for (let i = 1; i < line.length; i++) ctx.lineTo(...line[i]);
        }
        ctx.stroke();
      }
      for (const { line, progress } of routes.values()) line.draw(ctx, progress(timeMs));
      ctx.restore();
    },
  };
}
