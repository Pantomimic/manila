// Tour: the camera shows the building by itself, for watching a seed without playing and for phones.
// It flies like the drone (so it never goes through a wall or floor), slowly, at eye height.
//   wander:  plans a route to somewhere 10-30 cells away through doorways it fits through, favouring
//            special rooms and places it hasn't been, follows it, and picks the next.
//   descend: heads for the nearest hole in the floor, stops over it and sinks to the floor below,
//            turning slowly as it goes, then looks for the next one. (It wanders while it finds none.)
import { CELL, SALT_H, SALT_V, lineKind, doorShape, roomCell } from './gen.js';
import { FH, levelOf, levelSeed, floorHole, stairAt } from './levels.js';
import { flyDrone } from './drone.js';

const EYE_T = 1.45, SPEED = 1.15, ARRIVE = 0.55;
const ds = new Float64Array(5), hole = new Float64Array(4);

// can the tour pass the edge? -1, or where along it (0..1) to cross
function gap(sL, salt, line, along) {
  const k = lineKind(sL, salt, line, along);
  if (k === 0) return 0.5;
  if (k !== 2) return -1;
  doorShape(sL, salt, line, along, ds);
  if (ds[0] === 3 || ds[3] < 1.9 || (ds[2] - ds[1]) * CELL < 0.8) return -1;
  return (ds[1] + ds[2]) / 2;
}
const K = (x, z) => (x + 1048576) * 2097152 + (z + 1048576);

export function createTour(seed) {
  let mode = '', lv = 0, phase = 0;            // phase 0: following the path, 1: sinking through a hole
  let path = [], pi = 0, holeX = 0, holeZ = 0, goalY = 0, t = 0, sway = 0;
  let bestD = 1e9, stuckT = 0, stuckN = 0, sinkY = 0, sinkT = 0, failN = 0;
  let camYaw = 0, camPitch = 0;
  const seen = new Map();                     // cell key -> time last passed
  // waypoints it got stuck at (a pillar in the doorway, a partition): routes avoid them from then on
  const blocked = new Set(), PK = (x, z) => Math.round(x * 4) * 131071 + Math.round(z * 4) + lv * 7919;

  // breadth-first search over the cells reachable from (x0, z0) on level lv, at most `max` cells.
  // pick(x, z, depth) returns a score (or -Infinity to skip); the best-scoring cell's route is returned
  // as waypoints [x, z, ...] (door crossing, cell centre, ...), or null
  function search(x0, z0, max, pick, stopAtFirst) {
    const sL = levelSeed(seed, lv);
    const par = new Map([[K(x0, z0), null]]), q = [x0, z0, 0];
    let best = null, bestS = -Infinity;
    for (let h = 0; h < q.length && par.size < max; h += 3) {
      const x = q[h], z = q[h + 1], dep = q[h + 2];
      if (dep > 0) {
        const s = pick(x, z, dep);
        if (s > bestS) { bestS = s; best = [x, z]; if (stopAtFirst) break; }
      }
      const nb = [
        [x + 1, z, gap(sL, SALT_V, x + 1, z), (x + 1) * CELL, null, z],
        [x - 1, z, gap(sL, SALT_V, x, z), x * CELL, null, z],
        [x, z + 1, gap(sL, SALT_H, z + 1, x), null, (z + 1) * CELL, x],
        [x, z - 1, gap(sL, SALT_H, z, x), null, z * CELL, x]];
      for (const [nx, nz, u, ex, ez, al] of nb) {
        const k = K(nx, nz);
        if (u < 0 || par.has(k)) continue;
        // crossing point on the edge
        const cx = ex !== null ? ex : (al + u) * CELL, cz = ez !== null ? ez : (al + u) * CELL;
        if (blocked.size && (blocked.has(PK(cx, cz)) || blocked.has(PK((nx + 0.5) * CELL, (nz + 0.5) * CELL)))) continue;
        par.set(k, [x, z, cx, cz]);
        q.push(nx, nz, dep + 1);
      }
    }
    if (!best) return null;
    const pts = [];
    let x = best[0], z = best[1];
    while (true) {
      const p = par.get(K(x, z));
      if (!p) break;
      pts.push((x + 0.5) * CELL, (z + 0.5) * CELL, p[2], p[3]);
      x = p[0]; z = p[1];
    }
    // reversed into travel order, as x, z pairs
    const out = [];
    for (let i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]);
    return out;
  }

  function planWander(pos, heading) {
    const x0 = Math.floor(pos[0] / CELL), z0 = Math.floor(pos[1] / CELL), sL = levelSeed(seed, lv);
    const hx = Math.sin(heading), hz = -Math.cos(heading);
    const r = search(x0, z0, 700, (x, z, dep) => {
      if (dep < 8) return -Infinity;
      const last = seen.get(K(x, z) + lv * 7);
      let s = Math.random() * 1.2 - Math.abs(dep - 18) * 0.04;
      if (last !== undefined) s -= 2.5 * Math.max(0, 1 - (t - last) / 240);
      if (roomCell(sL, x, z) >= 0) s += 0.9;
      const dx = x - x0, dz = z - z0, n = Math.hypot(dx, dz) || 1;
      s += 0.6 * (dx * hx + dz * hz) / n;     // keep going roughly the same way
      return s;
    });
    path = r || []; pi = 0; bestD = 1e9; stuckT = 0;
  }
  function planDescend(pos, heading) {
    const x0 = Math.floor(pos[0] / CELL), z0 = Math.floor(pos[1] / CELL);
    const r = search(x0, z0, 2500, (x, z) => {
      if (!floorHole(seed, lv, x, z, hole) || stairAt(seed, lv - 1, x, z)) return -Infinity;
      if (hole[2] - hole[0] < 0.7 || hole[3] - hole[1] < 0.7) return -Infinity;
      return 1;
    }, true);
    if (!r) { failN++; planWander(pos, heading); holeX = NaN; return; }
    failN = 0;
    const hx = r[r.length - 2], hz = r[r.length - 1];
    floorHole(seed, lv, Math.floor(hx / CELL), Math.floor(hz / CELL), hole);
    holeX = (hole[0] + hole[2]) / 2; holeZ = (hole[1] + hole[3]) / 2;
    r.push(holeX, holeZ);
    path = r; pi = 0; bestD = 1e9; stuckT = 0;
  }
  const plan = (pos, heading) => mode === 'descend' ? planDescend(pos, heading) : planWander(pos, heading);

  return {
    get mode() { return mode; },
    get info() { return { phase, pi, n: path.length, holeX, holeZ, lv, failN }; },
    // start from where the camera is (pos: x, z; d: the drone state; yaw, pitch: the current view)
    start(m, pos, d, yaw, pitch) {
      mode = m; lv = levelOf(d.y); goalY = lv * FH + EYE_T; phase = 0; stuckN = 0; failN = 0;
      camYaw = yaw; camPitch = pitch;
      plan(pos, yaw);
    },
    stop() { mode = ''; path = []; },
    // one frame: moves pos/d and writes cam.yaw / cam.pitch
    step(pos, d, cam, dt) {
      t += dt; sway += dt;
      const cx = Math.floor(pos[0] / CELL), cz = Math.floor(pos[1] / CELL);
      seen.set(K(cx, cz) + lv * 7, t);
      let f = 0, yaw = camYaw, wantPitch = Math.sin(sway * 0.09) * 0.05 - 0.04, turn = 1.3;
      if (phase === 1) {
        // sinking: hold over the hole, drop to eye height on the floor below, look around slowly
        const u = Math.max(-1, Math.min(1, (goalY - d.y) * 1.2));
        flyDrone(seed, pos, d, 0, 0, u, false, camYaw, dt, SPEED);
        pos[0] += (holeX - pos[0]) * Math.min(1, dt * 1.5); pos[1] += (holeZ - pos[1]) * Math.min(1, dt * 1.5);
        camYaw += dt * 0.22; wantPitch = -0.3;
        sinkT += dt;
        if (Math.abs(d.y - sinkY) > 0.05) { sinkY = d.y; sinkT = 0; }
        if (Math.abs(goalY - d.y) < 0.06 || sinkT > 3) {          // there (or something below stopped it)
          lv = levelOf(d.y); goalY = lv * FH + EYE_T; phase = 0; plan(pos, camYaw);
        }
      } else {
        if (pi >= path.length) {
          if (mode === 'descend' && path.length && !Number.isNaN(holeX) && Math.hypot(pos[0] - holeX, pos[1] - holeZ) < 0.35) {
            phase = 1; lv--; goalY = lv * FH + EYE_T; sinkY = d.y; sinkT = 0;
          } else plan(pos, camYaw);
        }
        if (pi < path.length) {
          // aim at the current waypoint, moving on once close; slow down for the last one
          let tx = path[pi], tz = path[pi + 1], dist = Math.hypot(tx - pos[0], tz - pos[1]);
          const lastPt = pi + 2 >= path.length;
          if (dist < (lastPt && mode === 'descend' ? 0.12 : ARRIVE)) { pi += 2; bestD = 1e9; stuckT = 0; }
          else {
            yaw = Math.atan2(tx - pos[0], -(tz - pos[1]));
            f = 1;
            const sp = SPEED * (lastPt ? Math.min(1, 0.25 + dist / 1.5) : 1);
            const u = Math.max(-1, Math.min(1, (goalY - d.y) * 1.5));
            flyDrone(seed, pos, d, 1, 0, u, false, yaw, dt, sp);
            // stuck on something (a pillar, a partition): skip the waypoint, then give up on the route
            if (dist < bestD - 0.15) { bestD = dist; stuckT = 0; }
            else if ((stuckT += dt) > 2.5) {
              stuckT = 0; bestD = 1e9;
              if (blocked.size > 4000) blocked.clear();
              blocked.add(PK(tx, tz));
              plan(pos, camYaw + Math.PI * (0.5 + Math.random()));
            }
          }
        } else flyDrone(seed, pos, d, 0, 0, 0, false, camYaw, dt, SPEED);
        // the view follows where it is going, a little late, with a slow drift side to side
        const v = d.v, sp2 = v[0] * v[0] + v[2] * v[2];
        if (sp2 > 0.04) yaw = Math.atan2(v[0], -v[2]);
        yaw += Math.sin(sway * 0.13) * 0.22;
        let dy = yaw - camYaw; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI;
        camYaw += dy * (1 - Math.exp(-dt * turn));
      }
      camPitch += (wantPitch - camPitch) * (1 - Math.exp(-dt * 1.2));
      cam.yaw = camYaw; cam.pitch = camPitch;
    },
  };
}
