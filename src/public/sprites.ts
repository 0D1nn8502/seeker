/**
 * Procedurally-built retro pixel-art sprites for Seeker.
 *
 * Everything here is drawn once at load time onto tiny offscreen canvases,
 * then blitted with imageSmoothingEnabled=false at render time for a chunky,
 * Hotline-Miami-ish top-down look. No external image files needed — this is
 * the same technique client.ts uses, just for sprites instead of the raw
 * canvas drawing calls it also makes directly (weapon overlays, particles).
 */
interface Palette {
  skin: string;
  hair: string;
  torso: string;
  torsoShade: string;
  pants: string;
  boots: string;
  accent: string;
}

const Sprites = (() => {
  const NATIVE_W = 22;
  const NATIVE_H = 26;

  const PALETTES: Record<'seeker' | 'hider', Palette> = {
    seeker: {
      skin: '#c9a27a',
      hair: '#241618',
      torso: '#7a1f1f',
      torsoShade: '#5c1616',
      pants: '#241f26',
      boots: '#100c10',
      accent: '#2b2b2b',
    },
    hider: {
      skin: '#d8b58c',
      hair: '#2e2418',
      torso: '#2f6fa8',
      torsoShade: '#245680',
      pants: '#35323f',
      boots: '#1a1620',
      accent: '#c9c9d8',
    },
  };

  /** Small deterministic PRNG so damage-stage blotches look the same every
   *  time a given (role, stage) sprite is (re)built, instead of using
   *  Math.random and getting a slightly different look each page load. */
  function mulberry32(seed: number): () => number {
    let a = seed;
    return function (): number {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeCanvas(w: number, h: number): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function get2dContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    return ctx;
  }

  /** Which way the character's body is oriented, independent of where their
   *  weapon/flashlight is aimed (that's drawn separately in client.ts using
   *  the aim angle — a body can walk one way while looking/shooting another,
   *  same as a real person). 'side' is drawn facing right; client.ts mirrors
   *  it horizontally for left, same trick used for the old single-view sprite. */
  type Facing = 'down' | 'up' | 'side';

  // ---- character sprite (role, walkFrame 0|1, damage stage 0-3, facing) ----
  function drawCharacter(ctx: CanvasRenderingContext2D, role: 'seeker' | 'hider', walkFrame: 0 | 1, stage: number, facing: Facing): void {
    ctx.clearRect(0, 0, NATIVE_W, NATIVE_H);
    ctx.imageSmoothingEnabled = false;

    // ground shadow — same for every facing
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(NATIVE_W / 2, NATIVE_H - 3, 7, 2.4, 0, 0, Math.PI * 2);
    ctx.fill();

    if (facing === 'side') {
      drawSideView(ctx, role, walkFrame);
    } else {
      drawFrontOrBackView(ctx, role, walkFrame, facing === 'up');
    }

    if (stage >= 1) applyDamage(ctx, stage, facing);
  }

  /** Front view (facing the camera, walking "down") or back view (walking
   *  "up", away from camera) — same silhouette, the only difference is the
   *  head: front shows a face, back shows a full head of hair and no eyes. */
  function drawFrontOrBackView(ctx: CanvasRenderingContext2D, role: 'seeker' | 'hider', walkFrame: 0 | 1, isBack: boolean): void {
    const pal = PALETTES[role];
    const legOffset = walkFrame === 0 ? 0 : 1;

    // legs (two small rects, alternating offset for a walk cycle)
    ctx.fillStyle = pal.pants;
    ctx.fillRect(7, 17 + legOffset, 3, 6 - legOffset);
    ctx.fillRect(12, 18 - legOffset, 3, 6 + legOffset);
    ctx.fillStyle = pal.boots;
    ctx.fillRect(7, 22 + legOffset, 3, 2);
    ctx.fillRect(12, 23 - legOffset, 3, 2);

    // arms
    ctx.fillStyle = pal.torsoShade;
    ctx.fillRect(3, 11, 3, 8);
    ctx.fillRect(16, 11, 3, 8);

    // torso
    ctx.fillStyle = pal.torso;
    ctx.fillRect(6, 9, 10, 10);
    ctx.fillStyle = pal.torsoShade;
    ctx.fillRect(6, 15, 10, 4);

    // head + hair
    ctx.fillStyle = pal.skin;
    ctx.beginPath();
    ctx.arc(NATIVE_W / 2, 6, 5, 0, Math.PI * 2);
    ctx.fill();

    if (isBack) {
      // Back of the head: hair covers the whole crown, no face visible.
      ctx.fillStyle = pal.hair;
      ctx.beginPath();
      ctx.arc(NATIVE_W / 2, 6, 5, 0, Math.PI * 2);
      ctx.fill();
      // A faint collar line reads as "back of shirt" and helps distinguish
      // this from the front view at a glance.
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(9, 9);
      ctx.lineTo(NATIVE_W / 2, 11);
      ctx.lineTo(13, 9);
      ctx.stroke();
    } else {
      ctx.fillStyle = pal.hair;
      ctx.beginPath();
      ctx.arc(NATIVE_W / 2, 4, 5, Math.PI, 0);
      ctx.fill();
      // small eye dots so the front view reads as a face, not just a blob
      ctx.fillStyle = 'rgba(20,15,15,0.75)';
      ctx.fillRect(NATIVE_W / 2 - 2.4, 6, 1, 1);
      ctx.fillRect(NATIVE_W / 2 + 1.4, 6, 1, 1);
    }

    // faint outline for readability against dark floor
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.lineWidth = 0.6;
    ctx.strokeRect(6, 9, 10, 10);
  }

  /** Side profile (drawn facing right; client.ts mirrors it for left). A
   *  real body is narrower side-on, with a forward-leaning stride and only
   *  the near arm/leg fully visible — this is what makes movement read as
   *  "walking that way" instead of just sliding sideways. */
  function drawSideView(ctx: CanvasRenderingContext2D, role: 'seeker' | 'hider', walkFrame: 0 | 1): void {
    const pal = PALETTES[role];
    const stride = walkFrame === 0 ? 1 : -1;

    // legs: a mid-stride scissor — one leg forward, one back, swapping per frame
    ctx.fillStyle = pal.pants;
    ctx.fillRect(9 + stride * 2, 17, 3, 6);
    ctx.fillRect(9 - stride * 1, 18, 3, 6);
    ctx.fillStyle = pal.boots;
    ctx.fillRect(9 + stride * 2, 22, 3, 2);
    ctx.fillRect(9 - stride * 1, 23, 3, 2);

    // trailing arm (far side, slightly behind torso so it doesn't overlap the front arm)
    ctx.fillStyle = pal.torsoShade;
    ctx.fillRect(9 - stride * 1, 11, 3, 7);

    // torso — narrower than the front/back view and shifted toward the
    // direction of travel so the character leans into their stride
    ctx.fillStyle = pal.torso;
    ctx.fillRect(7, 9, 8, 10);
    ctx.fillStyle = pal.torsoShade;
    ctx.fillRect(7, 15, 8, 4);

    // leading arm, drawn on top, slightly forward
    ctx.fillStyle = pal.torsoShade;
    ctx.fillRect(13 + Math.max(0, stride), 11, 3, 7);

    // head: offset slightly forward with a small nose bump so the profile
    // is unambiguous about which way it's facing
    ctx.fillStyle = pal.skin;
    ctx.beginPath();
    ctx.arc(NATIVE_W / 2, 6, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(NATIVE_W / 2 + 3, 5, 2, 2); // nose bump, facing right
    ctx.fillStyle = pal.hair;
    ctx.beginPath();
    ctx.arc(NATIVE_W / 2 - 0.5, 4, 5, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = 'rgba(20,15,15,0.75)';
    ctx.fillRect(NATIVE_W / 2 + 1.4, 6, 1, 1);

    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.lineWidth = 0.6;
    ctx.strokeRect(7, 9, 8, 10);
  }

  function applyDamage(ctx: CanvasRenderingContext2D, stage: number, facing: Facing): void {
    // The side view's torso is narrower and shifted a little (see
    // drawSideView), so wounds are scattered over a slightly tighter box to
    // keep them landing on the body instead of floating past its edge.
    const torsoX = facing === 'side' ? 7 : 6;
    const torsoW = facing === 'side' ? 8 : 10;
    const rng = mulberry32(1337 + stage * 97);
    const spots = stage === 1 ? 3 : stage === 2 ? 6 : 10;
    for (let i = 0; i < spots; i++) {
      const x = torsoX + rng() * torsoW;
      const y = 8 + rng() * (stage >= 3 ? 16 : 11);
      const r = 0.8 + rng() * (stage >= 3 ? 2.2 : 1.4);
      ctx.fillStyle = `rgba(${120 + Math.floor(rng() * 40)}, ${8 + Math.floor(rng() * 10)}, ${14 + Math.floor(rng() * 10)}, ${0.55 + rng() * 0.35})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (stage >= 2) {
      // a torn dark gash on the torso
      ctx.fillStyle = 'rgba(20,2,4,0.6)';
      ctx.fillRect(torsoX + 3, 12, 4, 2);
    }
    if (stage >= 3) {
      // heavy bloodied torso — near-solid dark red wash
      ctx.fillStyle = 'rgba(90,6,10,0.45)';
      ctx.fillRect(torsoX, 9, torsoW, 10);
      // blood dripping down the legs
      ctx.fillStyle = 'rgba(110,8,12,0.6)';
      ctx.fillRect(8, 19, 1.4, 6);
      ctx.fillRect(13, 19, 1.4, 6);
    }
  }

  const characterCache = new Map<string, HTMLCanvasElement>();
  function getCharacter(role: 'seeker' | 'hider', walkFrame: 0 | 1, stage: number, facing: Facing): HTMLCanvasElement {
    const clampedStage = Math.min(3, Math.max(0, stage));
    const key = `${role}_${walkFrame}_${clampedStage}_${facing}`;
    let cached = characterCache.get(key);
    if (!cached) {
      cached = makeCanvas(NATIVE_W, NATIVE_H);
      drawCharacter(get2dContext(cached), role, walkFrame, clampedStage, facing);
      characterCache.set(key, cached);
    }
    return cached;
  }

  function shade(hex: string, factor: number): string {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.floor(((n >> 16) & 0xff) * factor);
    const g = Math.floor(((n >> 8) & 0xff) * factor);
    const b = Math.floor((n & 0xff) * factor);
    return `rgb(${r},${g},${b})`;
  }

  // ---- corpse marker (drawn once at a death location, stays for the match) ----
  const corpseCache = new Map<'seeker' | 'hider', HTMLCanvasElement>();
  function getCorpse(role: 'seeker' | 'hider'): HTMLCanvasElement {
    let cached = corpseCache.get(role);
    if (!cached) {
      cached = makeCanvas(NATIVE_H, NATIVE_W); // rotated footprint (lying down)
      const ctx = get2dContext(cached);
      const pal = PALETTES[role];
      ctx.save();
      ctx.translate(cached.width / 2, cached.height / 2);
      ctx.rotate(Math.PI / 2);
      ctx.translate(-NATIVE_W / 2, -NATIVE_H / 2);
      // desaturated, darker rendition sprawled on the ground
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(NATIVE_W / 2, NATIVE_H - 6, 9, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = shade(pal.pants, 0.6);
      ctx.fillRect(6, 16, 4, 7);
      ctx.fillRect(12, 16, 4, 7);
      ctx.fillStyle = shade(pal.torso, 0.55);
      ctx.fillRect(6, 8, 10, 10);
      ctx.fillStyle = shade(pal.skin, 0.6);
      ctx.beginPath();
      ctx.arc(NATIVE_W / 2, 6, 5, 0, Math.PI * 2);
      ctx.fill();
      // pool of blood beneath the body
      ctx.fillStyle = 'rgba(110,8,12,0.55)';
      ctx.beginPath();
      ctx.ellipse(NATIVE_W / 2, NATIVE_H / 2 + 2, 11, 8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = shade(pal.torso, 0.55);
      ctx.fillRect(6, 8, 10, 10);
      ctx.restore();
      corpseCache.set(role, cached);
    }
    return cached;
  }

  // ---- blood splat decals (a handful of cached variants, gory + irregular) ----
  const SPLAT_COUNT = 6;
  const splatCache: HTMLCanvasElement[] = [];
  function buildSplat(seed: number): HTMLCanvasElement {
    const size = 40;
    const c = makeCanvas(size, size);
    const ctx = get2dContext(c);
    const rng = mulberry32(seed);
    const cx = size / 2;
    const cy = size / 2;
    const blobs = 5 + Math.floor(rng() * 5);
    for (let i = 0; i < blobs; i++) {
      const a = rng() * Math.PI * 2;
      const dist = rng() * size * 0.32;
      const x = cx + Math.cos(a) * dist;
      const y = cy + Math.sin(a) * dist;
      const r = 3 + rng() * 7;
      ctx.fillStyle = `rgba(${100 + Math.floor(rng() * 40)},${4 + Math.floor(rng() * 10)},${8 + Math.floor(rng() * 10)},${0.55 + rng() * 0.35})`;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * (0.6 + rng() * 0.5), rng() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    // a few thin drip streaks radiating out
    const drips = 3 + Math.floor(rng() * 4);
    for (let i = 0; i < drips; i++) {
      const a = rng() * Math.PI * 2;
      const len = size * (0.25 + rng() * 0.3);
      ctx.strokeStyle = `rgba(90,4,8,${0.4 + rng() * 0.3})`;
      ctx.lineWidth = 1 + rng() * 1.6;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      ctx.stroke();
    }
    return c;
  }
  function getBloodSplat(seed: number): HTMLCanvasElement {
    const idx = Math.abs(Math.floor(seed)) % SPLAT_COUNT;
    if (!splatCache[idx]) splatCache[idx] = buildSplat(idx * 971 + 13);
    return splatCache[idx];
  }

  return {
    NATIVE_W,
    NATIVE_H,
    getCharacter,
    getCorpse,
    getBloodSplat,
  };
})();
