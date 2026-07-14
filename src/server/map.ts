/**
 * Map definition + geometry helpers (collision, line-of-sight) for Seeker.
 *
 * The world is a dark facility: a central building with rooms/corridors,
 * surrounded by an outer yard scattered with cover (crates/pillars). Nothing
 * here is randomly generated per-match — it's a fixed, hand-placed layout so
 * the "good hiding spots" are consistent and learnable across games.
 */
import type { WallRect, WallKind, PropVariant } from './types';

export const WORLD_W = 2400;
export const WORLD_H = 1600;
const WALL_THICK = 40;

export const walls: WallRect[] = [];

function addWall(x: number, y: number, w: number, h: number, kind: WallKind = 'wall', variant?: PropVariant): void {
  walls.push({ x, y, w, h, kind, variant });
}

// --- Outer boundary: the derelict facility's exterior shell ---
addWall(0, 0, WORLD_W, WALL_THICK, 'boundary'); // top
addWall(0, WORLD_H - WALL_THICK, WORLD_W, WALL_THICK, 'boundary'); // bottom
addWall(0, 0, WALL_THICK, WORLD_H, 'boundary'); // left
addWall(WORLD_W - WALL_THICK, 0, WALL_THICK, WORLD_H, 'boundary'); // right

// --- Central building shell (700,350) to (1700,1250) with door gaps ---
const BUILDING = { x: 700, y: 350, w: 1000, h: 900 };
// top wall with a door gap in the middle
addWall(BUILDING.x, BUILDING.y, 380, WALL_THICK);
addWall(BUILDING.x + 380 + 240, BUILDING.y, BUILDING.w - 380 - 240, WALL_THICK);
// bottom wall with a door gap
addWall(BUILDING.x, BUILDING.y + BUILDING.h - WALL_THICK, 380, WALL_THICK);
addWall(BUILDING.x + 380 + 240, BUILDING.y + BUILDING.h - WALL_THICK, BUILDING.w - 380 - 240, WALL_THICK);
// left wall with a door gap
addWall(BUILDING.x, BUILDING.y, WALL_THICK, 320);
addWall(BUILDING.x, BUILDING.y + 320 + 220, WALL_THICK, BUILDING.h - 320 - 220);
// right wall with a door gap
addWall(BUILDING.x + BUILDING.w - WALL_THICK, BUILDING.y, WALL_THICK, 320);
addWall(BUILDING.x + BUILDING.w - WALL_THICK, BUILDING.y + 320 + 220, WALL_THICK, BUILDING.h - 320 - 220);

// --- Interior rooms/corridors inside the building ---
// Vertical divider with two door gaps, creates east/west wings
addWall(1150, BUILDING.y, WALL_THICK, 260);
addWall(1150, BUILDING.y + 260 + 180, WALL_THICK, 200);
addWall(1150, BUILDING.y + 260 + 180 + 200 + 180, WALL_THICK, BUILDING.h - (260 + 180 + 200 + 180));

// Horizontal divider in the west wing, one door gap
addWall(BUILDING.x, 780, 260, WALL_THICK);
addWall(BUILDING.x + 260 + 200, 780, 1150 - (BUILDING.x + 260 + 200), WALL_THICK);

// Horizontal divider in the east wing, one door gap
addWall(1150 + WALL_THICK, 700, 260, WALL_THICK);
addWall(1150 + WALL_THICK + 260 + 200, 700, (BUILDING.x + BUILDING.w) - (1150 + WALL_THICK + 260 + 200), WALL_THICK);

// --- Office furniture as cover, scattered through the interior rooms ---
// Same footprints as the old generic "cover blocks" — just themed and tagged
// now so the client can draw an actual desk/cabinet/etc instead of a flat box.
addWall(830, 480, 90, 90, 'furniture', 'desk');
addWall(1420, 460, 90, 90, 'furniture', 'filing-cabinet');
addWall(1420, 980, 110, 60, 'furniture', 'break-table');
addWall(850, 1020, 110, 60, 'furniture', 'cubicle');
addWall(1230, 900, 70, 140, 'furniture', 'server-rack');

// --- Outer yard cover: an abandoned lot's worth of junk and overgrowth ---
const YARD_COVER: Array<[number, number, number, number, PropVariant]> = [
  [200, 200, 90, 90, 'dumpster'], [380, 500, 60, 140, 'pallet-stack'], [220, 900, 140, 60, 'car-husk'],
  [260, 1250, 90, 90, 'planter'], [520, 1350, 130, 50, 'crate-stack'], [130, 620, 60, 60, 'barrel'],
  [2100, 220, 90, 90, 'dumpster'], [1980, 520, 60, 140, 'pallet-stack'], [2150, 850, 140, 60, 'car-husk'],
  [2080, 1250, 90, 90, 'planter'], [1850, 1380, 130, 50, 'crate-stack'], [2250, 620, 60, 60, 'barrel'],
  [900, 150, 160, 45, 'fence-section'], [1350, 150, 160, 45, 'fence-section'],
  [900, 1400, 160, 45, 'fence-section'], [1350, 1400, 160, 45, 'fence-section'],
];
for (const [x, y, w, h, variant] of YARD_COVER) addWall(x, y, w, h, 'yard', variant);

// Fixed candidate spawn points spread across the map (yard + rooms). Each is
// checked against the current wall layout at spawn time, so this list can be
// edited freely without risking someone spawning inside a wall.
const SPAWN_CANDIDATES: Array<{ x: number; y: number }> = [
  { x: 120, y: 120 }, { x: 2280, y: 120 }, { x: 120, y: 1480 }, { x: 2280, y: 1480 },
  { x: 1200, y: 120 }, { x: 1200, y: 1480 }, { x: 120, y: 800 }, { x: 2280, y: 800 },
  { x: 900, y: 550 }, { x: 1500, y: 550 }, { x: 900, y: 1000 }, { x: 1500, y: 1050 },
  { x: 1200, y: 850 }, { x: 460, y: 300 }, { x: 1950, y: 300 }, { x: 460, y: 1300 },
  { x: 1950, y: 1300 }, { x: 300, y: 1050 },
];

/**
 * Push a circle out of any wall it overlaps, iterating a few times so it
 * settles cleanly out of corners too. Used every tick to resolve movement.
 */
export function resolveCircleCollisions(x: number, y: number, radius: number): { x: number; y: number } {
  let px = x;
  let py = y;
  for (let iter = 0; iter < 4; iter++) {
    for (const w of walls) {
      const closestX = Math.max(w.x, Math.min(px, w.x + w.w));
      const closestY = Math.max(w.y, Math.min(py, w.y + w.h));
      const dx = px - closestX;
      const dy = py - closestY;
      const distSq = dx * dx + dy * dy;
      if (distSq < radius * radius) {
        const dist = Math.sqrt(distSq) || 0.0001;
        const overlap = radius - dist;
        px += (dx / dist) * overlap;
        py += (dy / dist) * overlap;
      }
    }
  }
  px = Math.max(WALL_THICK + radius, Math.min(WORLD_W - WALL_THICK - radius, px));
  py = Math.max(WALL_THICK + radius, Math.min(WORLD_H - WALL_THICK - radius, py));
  return { x: px, y: py };
}

export function circleIntersectsAnyWall(x: number, y: number, radius: number): boolean {
  for (const w of walls) {
    const closestX = Math.max(w.x, Math.min(x, w.x + w.w));
    const closestY = Math.max(w.y, Math.min(y, w.y + w.h));
    const dx = x - closestX;
    const dy = y - closestY;
    if (dx * dx + dy * dy < radius * radius) return true;
  }
  return false;
}

/** Liang-Barsky segment vs AABB intersection test. */
function segmentIntersectsRect(x0: number, y0: number, x1: number, y1: number, rect: WallRect): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let tMin = 0;
  let tMax = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - rect.x, rect.x + rect.w - x0, y0 - rect.y, rect.y + rect.h - y0];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > tMax) return false;
        if (t > tMin) tMin = t;
      } else {
        if (t < tMin) return false;
        if (t < tMax) tMax = t;
      }
    }
  }
  return true;
}

/** True if nothing between the two points blocks sight — the backbone of
 *  both "can I shoot/hit this" and "can I see this player at all" checks. */
export function hasLineOfSight(x0: number, y0: number, x1: number, y1: number): boolean {
  for (const w of walls) {
    if (segmentIntersectsRect(x0, y0, x1, y1, w)) return false;
  }
  return true;
}

export interface RayHit {
  x: number;
  y: number;
  dist: number;
  hitWall: boolean;
}

/** Cast a ray from (x,y) at `angle`, up to `maxDist`, stopping at the first
 *  wall. Used for the gunshot tracer / muzzle-flash visual, not for hit
 *  detection itself (that's a straight line-of-sight + cone-angle check). */
export function castRay(x: number, y: number, angle: number, maxDist: number): RayHit {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let closest = maxDist;
  let hitWall = false;
  const steps = 60; // coarse march, fine enough for vision-cone rendering
  const stepLen = maxDist / steps;
  let px = x;
  let py = y;
  for (let i = 1; i <= steps; i++) {
    px = x + dx * stepLen * i;
    py = y + dy * stepLen * i;
    if (circleIntersectsAnyWall(px, py, 2)) {
      closest = stepLen * i;
      hitWall = true;
      break;
    }
  }
  return { x: x + dx * closest, y: y + dy * closest, dist: closest, hitWall };
}

/** Pick a random clear spawn point, falling back to map center if every
 *  candidate is somehow blocked (shouldn't happen with the fixed layout). */
export function randomSpawnPoint(radius: number): { x: number; y: number } {
  const shuffled = [...SPAWN_CANDIDATES].sort(() => Math.random() - 0.5);
  for (const c of shuffled) {
    if (!circleIntersectsAnyWall(c.x, c.y, radius + 10)) return { x: c.x, y: c.y };
  }
  return { x: WORLD_W / 2, y: WORLD_H / 2 };
}
