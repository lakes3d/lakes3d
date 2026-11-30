// Offline route-finding along OpenStreetMap paths (network built by pipeline/build_paths.py).
//
// Cost is walking effort, not plain distance: Naismith-style, each metre of climb counts like
// ~8 m on the flat, and roads cost more than paths so routes prefer footpaths.

// roads count as longer than they are, so a footpath is chosen unless the road saves real distance
// (walkers' guides keep to paths; tests found routes taking a lane or the A591 to save a few hundred metres)
const KIND_FACTOR = [1, 1.4, 2.5]; // path, minor road, main road
// Scrambles and alpine-grade paths (Striding Edge, Sharp Edge) count as three times their length, so a
// route only uses one when there's no reasonable walkers' way round, or when a stop asks for it.
const SCRAMBLE_FACTOR = 3;
const CLIMB_M = 8; // 1 m up ~ 8 m on the flat (Naismith: 600 m per hour vs 5 km/h)
const DOWN_M = 1; // steep descents are slow too, but much less so
const COS = Math.cos((54.5 * Math.PI) / 180);
const M_PER_DEG = 111320;

/** Quick flat-earth distance in metres (fine across the Lakes). */
function fd(ax, ay, bx, by) {
  return Math.hypot((bx - ax) * COS, by - ay) * M_PER_DEG;
}

export async function loadRouter(blobOrUrl) {
  const blob = typeof blobOrUrl === 'string' ? await (await fetch(blobOrUrl)).blob() : blobOrUrl;
  const raw = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return new Router(raw);
}

class Router {
  constructor(buf) {
    const dv = new DataView(buf);
    if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'LKP1') throw new Error('bad path network file');
    const nN = dv.getUint32(4, true);
    const nE = dv.getUint32(8, true);
    const nP = dv.getUint32(12, true);
    let o = 16;
    const ni = new Int32Array(buf.slice(o, o + nN * 8));
    o += nN * 8;
    this.nx = new Float64Array(nN);
    this.ny = new Float64Array(nN);
    for (let i = 0; i < nN; i++) {
      this.nx[i] = ni[2 * i] / 1e6;
      this.ny[i] = ni[2 * i + 1] / 1e6;
    }
    // edges: 24 bytes each
    this.ea = new Uint32Array(nE);
    this.eb = new Uint32Array(nE);
    this.ep = new Uint32Array(nE);
    this.en = new Uint16Array(nE);
    this.ec = new Uint16Array(nE);
    this.elen = new Float32Array(nE);
    this.eup = new Float32Array(nE);
    this.edown = new Float32Array(nE);
    for (let i = 0; i < nE; i++, o += 24) {
      this.ea[i] = dv.getUint32(o, true);
      this.eb[i] = dv.getUint32(o + 4, true);
      this.ep[i] = dv.getUint32(o + 8, true);
      this.en[i] = dv.getUint16(o + 12, true);
      this.ec[i] = dv.getUint16(o + 14, true);
      this.elen[i] = dv.getFloat32(o + 16, true);
      this.eup[i] = dv.getUint16(o + 20, true) / 10;
      this.edown[i] = dv.getUint16(o + 22, true) / 10;
    }
    const pi = new Int32Array(buf.slice(o, o + nP * 8));
    this.px = new Float64Array(nP);
    this.py = new Float64Array(nP);
    for (let i = 0; i < nP; i++) {
      this.px[i] = pi[2 * i] / 1e6;
      this.py[i] = pi[2 * i + 1] / 1e6;
    }
    this.nN = nN;
    this.nE = nE;
    // newer networks store each section's steepest sustained gradient; older ones don't
    this.hasSteep = this.ec.some((c) => c >> 9);
    this.buildAdjacency();
    this.buildComponents();
    this.buildGrid();
  }

  buildAdjacency() {
    const deg = new Uint32Array(this.nN + 1);
    for (let e = 0; e < this.nE; e++) {
      deg[this.ea[e] + 1]++;
      deg[this.eb[e] + 1]++;
    }
    for (let i = 0; i < this.nN; i++) deg[i + 1] += deg[i];
    this.adjStart = deg;
    this.adj = new Int32Array(deg[this.nN]); // +edge+1 = forward (a->b), -(edge+1) = backward
    const fill = deg.slice(0, this.nN);
    for (let e = 0; e < this.nE; e++) {
      this.adj[fill[this.ea[e]]++] = e + 1;
      this.adj[fill[this.eb[e]]++] = -(e + 1);
    }
  }

  buildComponents() {
    const parent = new Int32Array(this.nN).map((_, i) => i);
    const find = (x) => {
      while (parent[x] !== x) x = parent[x] = parent[parent[x]];
      return x;
    };
    for (let e = 0; e < this.nE; e++) {
      const a = find(this.ea[e]);
      const b = find(this.eb[e]);
      if (a !== b) parent[a] = b;
    }
    this.comp = new Int32Array(this.nN);
    for (let i = 0; i < this.nN; i++) this.comp[i] = find(i);
  }

  /** Coordinates of edge e from a to b (including both ends). */
  edgeCoords(e) {
    const out = [[this.nx[this.ea[e]], this.ny[this.ea[e]]]];
    for (let i = this.ep[e], end = i + this.en[e]; i < end; i++) out.push([this.px[i], this.py[i]]);
    out.push([this.nx[this.eb[e]], this.ny[this.eb[e]]]);
    return out;
  }

  // Spatial grid of edge segments, for snapping a tap to the nearest path.
  buildGrid() {
    const CELL = 0.004; // degrees (~260 m east-west, ~450 m north-south)
    this.cell = CELL;
    const cells = new Map();
    for (let e = 0; e < this.nE; e++) {
      const c = this.edgeCoords(e);
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const [x, y] of c) {
        if (x < minx) minx = x;
        if (x > maxx) maxx = x;
        if (y < miny) miny = y;
        if (y > maxy) maxy = y;
      }
      for (let gx = Math.floor(minx / CELL); gx <= Math.floor(maxx / CELL); gx++) {
        for (let gy = Math.floor(miny / CELL); gy <= Math.floor(maxy / CELL); gy++) {
          const k = gx * 100000 + gy;
          let l = cells.get(k);
          if (!l) cells.set(k, (l = []));
          l.push(e);
        }
      }
    }
    this.grid = cells;
  }

  /**
   * Nearest point on the network to [lon, lat] within maxDist metres.
   * Returns { e, t (metres from a), point: [lon, lat], dist } or null.
   */
  snap([lon, lat], maxDist = 80) {
    const CELL = this.cell;
    const r = Math.ceil(maxDist / (M_PER_DEG * COS) / CELL);
    const gx0 = Math.floor(lon / CELL);
    const gy0 = Math.floor(lat / CELL);
    let best = null;
    const seen = new Set();
    for (let gx = gx0 - r; gx <= gx0 + r; gx++) {
      for (let gy = gy0 - r; gy <= gy0 + r; gy++) {
        const l = this.grid.get(gx * 100000 + gy);
        if (!l) continue;
        for (const e of l) {
          if (seen.has(e)) continue;
          seen.add(e);
          const c = this.edgeCoords(e);
          let along = 0;
          for (let i = 1; i < c.length; i++) {
            const [ax, ay] = c[i - 1];
            const [bx, by] = c[i];
            // project in a locally-square frame
            const vx = (bx - ax) * COS;
            const vy = by - ay;
            const wx = (lon - ax) * COS;
            const wy = lat - ay;
            const L2 = vx * vx + vy * vy;
            const t = L2 > 0 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / L2)) : 0;
            const qx = ax + (bx - ax) * t;
            const qy = ay + (by - ay) * t;
            const d = fd(lon, lat, qx, qy);
            const segLen = fd(ax, ay, bx, by);
            if (d <= maxDist && (!best || d < best.dist)) {
              best = { e, seg: i - 1, frac: t, t: along + segLen * t, point: [qx, qy], dist: d };
            }
            along += segLen;
          }
        }
      }
    }
    if (best) best.total = this.measured(best.e);
    return best;
  }

  /** Flat length of the edge's geometry (to turn snap positions into fractions of the stored length). */
  measured(e) {
    const c = this.edgeCoords(e);
    let d = 0;
    for (let i = 1; i < c.length; i++) d += fd(c[i - 1][0], c[i - 1][1], c[i][0], c[i][1]);
    return d || 1;
  }

  /** Effort of walking a fraction f (0..1) of edge e, forwards (a->b) or backwards. */
  cost(e, forward, f = 1) {
    const cls = this.ec[e];
    const k = (KIND_FACTOR[cls & 3] ?? 1) * ((cls & 32) || ((cls >> 2) & 7) >= 4 ? SCRAMBLE_FACTOR : 1);
    const up = forward ? this.eup[e] : this.edown[e];
    const down = forward ? this.edown[e] : this.eup[e];
    return f * (this.elen[e] * k + up * CLIMB_M + down * DOWN_M);
  }

  /** Part of edge e between two distances along it (from a), as coordinates, in the order given. */
  partial(e, t0, t1) {
    const c = this.edgeCoords(e);
    const lo = Math.min(t0, t1);
    const hi = Math.max(t0, t1);
    const out = [];
    let along = 0;
    const at = (i, t) => {
      const [ax, ay] = c[i - 1];
      const [bx, by] = c[i];
      const L = fd(ax, ay, bx, by) || 1;
      const f = (t - along) / L;
      return [ax + (bx - ax) * f, ay + (by - ay) * f];
    };
    for (let i = 1; i < c.length; i++) {
      const L = fd(c[i - 1][0], c[i - 1][1], c[i][0], c[i][1]);
      if (!out.length && lo <= along + L) out.push(at(i, Math.max(lo, along)));
      if (out.length) {
        if (hi <= along + L) {
          out.push(at(i, hi));
          break;
        }
        out.push(c[i]);
      }
      along += L;
    }
    if (out.length < 2) out.push(out[0] ?? c[0]);
    return t0 <= t1 ? out : out.reverse();
  }

  /**
   * Route between two snapped points. Returns coordinates along paths, or null if they aren't
   * connected (different islands of the network).
   */
  route(s, g, opts = {}) {
    const { nx, ny } = this;
    // opts.penalty(e) >= 1 makes an edge less attractive (to steer round a place or off scrambles)
    const pen = opts.penalty ?? (() => 1);
    if (s.e === g.e) {
      const same = this.partial(s.e, s.t, g.t);
      same.parts = [[s.e, g.t >= s.t, Math.abs(g.t - s.t) / s.total]];
      same.info = this.summarise(same.parts);
      return same;
    }
    const cs = this.comp[this.ea[s.e]];
    if (cs !== this.comp[this.ea[g.e]]) return null;

    const N = this.nN;
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N); // signed edge used to arrive (+ forward, - backward), 0 = start
    const done = new Uint8Array(N);
    const heap = new Heap();
    const [gx, gy] = g.point;
    const h = (n) => fd(nx[n], ny[n], gx, gy);

    // leave the start edge towards a (backwards) or b (forwards)
    const fs = s.t / s.total;
    const startA = this.cost(s.e, false, fs) * pen(s.e);
    const startB = this.cost(s.e, true, 1 - fs) * pen(s.e);
    const ia = this.ea[s.e];
    const ib = this.eb[s.e];
    dist[ia] = startA;
    prev[ia] = 0;
    heap.push(ia, startA + h(ia));
    if (startB < dist[ib]) {
      dist[ib] = startB;
      prev[ib] = 0;
      heap.push(ib, startB + h(ib));
    }
    // arrive on the goal edge from a (forwards) or b (backwards)
    const fg = g.t / g.total;
    const ga = this.ea[g.e];
    const gb = this.eb[g.e];
    const endFromA = this.cost(g.e, true, fg) * pen(g.e);
    const endFromB = this.cost(g.e, false, 1 - fg) * pen(g.e);
    let best = Infinity;
    let bestEnd = -1;

    while (heap.size) {
      const [n, f] = heap.pop();
      if (done[n]) continue;
      if (f >= best) break;
      done[n] = 1;
      if (n === ga && dist[n] + endFromA < best) {
        best = dist[n] + endFromA;
        bestEnd = n;
      }
      if (n === gb && dist[n] + endFromB < best) {
        best = dist[n] + endFromB;
        bestEnd = n;
      }
      for (let i = this.adjStart[n]; i < this.adjStart[n + 1]; i++) {
        const se = this.adj[i];
        const e = Math.abs(se) - 1;
        const fwd = se > 0;
        const m = fwd ? this.eb[e] : this.ea[e];
        if (done[m]) continue;
        const d = dist[n] + this.cost(e, fwd) * pen(e);
        if (d < dist[m]) {
          dist[m] = d;
          prev[m] = se;
          heap.push(m, d + h(m));
        }
      }
    }
    if (bestEnd < 0) return null;

    // walk back to the start
    const chain = [];
    let n = bestEnd;
    while (prev[n] !== 0) {
      const se = prev[n];
      chain.push(se);
      const e = Math.abs(se) - 1;
      n = se > 0 ? this.ea[e] : this.eb[e];
    }
    chain.reverse();
    const out = n === ia ? this.partial(s.e, s.t, 0) : this.partial(s.e, s.t, s.total);
    const parts = [n === ia ? [s.e, false, fs] : [s.e, true, 1 - fs]]; // [edge, forwards?, fraction walked]
    for (const se of chain) {
      const e = Math.abs(se) - 1;
      const c = this.edgeCoords(e);
      if (se < 0) c.reverse();
      out.push(...c.slice(1));
      parts.push([e, se > 0, 1]);
    }
    const tail = bestEnd === ga ? this.partial(g.e, 0, g.t) : this.partial(g.e, g.total, g.t);
    out.push(...tail.slice(1));
    parts.push(bestEnd === ga ? [g.e, true, fg] : [g.e, false, 1 - fg]);
    out.parts = parts; // [edge, forwards?, fraction walked]
    out.info = this.summarise(parts);
    return out;
  }

  /**
   * What a route is made of, from the network's own measurements: length, climb, how much is on
   * roads, the hardest grade of path (OpenStreetMap sac_scale), whether any part is tagged as a
   * scramble, and the steepest sustained section.
   */
  summarise(parts) {
    const info = { length: 0, up: 0, down: 0, road: 0, sac: 0, scramble: 0, rough: 0, steepest: null };
    for (const [e, fwd, f] of parts) {
      const len = this.elen[e] * f;
      const up = (fwd ? this.eup[e] : this.edown[e]) * f;
      const down = (fwd ? this.edown[e] : this.eup[e]) * f;
      info.length += len;
      info.up += up;
      info.down += down;
      const cls = this.ec[e];
      if (cls & 3) info.road += len;
      info.sac = Math.max(info.sac, (cls >> 2) & 7);
      if (cls & 32) info.scramble += len;
      else if (((cls >> 2) & 7) >= 3) info.rough += len;
      const st = this.steepness(e, fwd);
      if (st && (!info.steepest || st.grade > info.steepest.grade)) {
        const c = this.edgeCoords(e);
        info.steepest = { ...st, c: c[Math.floor(c.length / 2)] };
      }
    }
    return info;
  }

  /**
   * The steepest sustained stretch of edge e (about 80 m), walked forwards (a->b) or not:
   * { grade (%), uphill } or null. Older network files fall back to climb over length.
   */
  steepness(e, fwd) {
    if (this.hasSteep) {
      const cls = this.ec[e];
      const grade = (cls >> 9) & 63;
      if (!grade) return null;
      const climbsAB = !!(cls >> 15);
      return { grade, uphill: fwd ? climbsAB : !climbsAB };
    }
    if (this.elen[e] < 60) return null;
    const up = fwd ? this.eup[e] : this.edown[e];
    const down = fwd ? this.edown[e] : this.eup[e];
    return { grade: (Math.max(up, down) / this.elen[e]) * 100, uphill: up >= down };
  }

  /** Edges with any part within `radius` metres of [lon, lat] (for steering a route round a place). */
  edgesNear([lon, lat], radius) {
    const CELL = this.cell;
    const r = Math.ceil(radius / (M_PER_DEG * COS) / CELL);
    const out = new Set();
    for (let gx = Math.floor(lon / CELL) - r; gx <= Math.floor(lon / CELL) + r; gx++) {
      for (let gy = Math.floor(lat / CELL) - r; gy <= Math.floor(lat / CELL) + r; gy++) {
        for (const e of this.grid.get(gx * 100000 + gy) ?? []) {
          if (out.has(e)) continue;
          if (this.edgeCoords(e).some(([x, y]) => fd(lon, lat, x, y) <= radius)) out.add(e);
        }
      }
    }
    return out;
  }

  /** True if OpenStreetMap marks this edge as a scramble or harder than a walkers' path. */
  isScramble(e) {
    const cls = this.ec[e];
    return !!(cls & 32) || ((cls >> 2) & 7) >= 4;
  }
}

class Heap {
  constructor() {
    this.n = [];
    this.k = [];
  }
  get size() {
    return this.n.length;
  }
  push(node, key) {
    const { n, k } = this;
    n.push(node);
    k.push(key);
    let i = n.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [n[p], n[i]] = [n[i], n[p]];
      [k[p], k[i]] = [k[i], k[p]];
      i = p;
    }
  }
  pop() {
    const { n, k } = this;
    const top = [n[0], k[0]];
    const ln = n.pop();
    const lk = k.pop();
    if (n.length) {
      n[0] = ln;
      k[0] = lk;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < n.length && k[l] < k[m]) m = l;
        if (r < n.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [n[m], n[i]] = [n[i], n[m]];
        [k[m], k[i]] = [k[i], k[m]];
        i = m;
      }
    }
    return top;
  }
}
