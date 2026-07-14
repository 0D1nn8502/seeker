/**
 * Core authoritative game state machine for Seeker.
 *
 * One GameRoom instance = one match room. The server owns all truth:
 * positions, hp, phase/timers, hit resolution, and — importantly — vision.
 * Fog-of-war is enforced *here*, not just drawn on the client: a client only
 * ever learns about another player's position if this module has decided
 * they're currently visible. That's what stops someone from opening devtools
 * and seeing through the dark.
 */
import type { Server } from 'socket.io';
import * as mapMod from './map';
import * as stats from './stats';
import type {
  Player,
  Role,
  Phase,
  Winner,
  InputState,
  ChatMessage,
  EffectPayload,
  PublicPlayerSummary,
  HiderListEntry,
  FullPlayerView,
  StateBroadcast,
} from './types';

const TICK_MS = 1000 / 30;
const COUNTDOWN_MS = 5000;
const DEFAULT_PHASE1_MS = 7 * 60 * 1000; // 7 minutes, changeable via setPhase1Duration()
const PHASE2_SAFETY_CAP_MS = 10 * 60 * 1000; // if phase2 runs this long, hiders win by survival
const RESULTS_MS = 9000; // how long the "ended" screen holds before returning to lobby
const MIN_PLAYERS = 2;

const PLAYER_RADIUS = 16;
// Bumped up from the original 230/248 so hiders have real room to break line
// of sight and juke around cover instead of getting run down in a straight
// line. The gap between the two is also wider now (was 18, now 35) so a
// hider who reacts fast enough can reliably put distance between themselves
// and the Seeker.
const SEEKER_SPEED = 255; // px/s
const HIDER_SPEED = 290; // px/s

const GUN_RANGE = 480;
const GUN_HALF_ANGLE = (7 * Math.PI) / 180;
const GUN_COOLDOWN_MS = 450;
const GUN_DAMAGE = 34; // three solid hits (34*3=102) eliminate a target

// Revolver mechanic, shared by anyone currently holding a gun (the Seeker
// always; a Hider once phase 2 starts) — six rounds, then a forced reload
// with no shots in the meantime. REVOLVER_RELOAD_MS is a little longer than
// the reload sound effect takes to play out, so the "empty" vulnerability
// window feels earned rather than instant.
const REVOLVER_CAPACITY = 6;
const REVOLVER_RELOAD_MS = 1600;

const MELEE_RANGE = 78;
const MELEE_HALF_ANGLE = (48 * Math.PI) / 180;
const FLASHLIGHT_DAMAGE = 8;
const FLASHLIGHT_COOLDOWN_MS = 650;
const MAX_HP = 100;

const SEEKER_AMBIENT_VISION = 90;
const SEEKER_FLASHLIGHT_RANGE = 480;
const SEEKER_FLASHLIGHT_HALF_ANGLE = (26 * Math.PI) / 180;
const HIDER_AMBIENT_VISION = 140;
const HIDER_FLASHLIGHT_RANGE = 270;
const HIDER_FLASHLIGHT_HALF_ANGLE = (20 * Math.PI) / 180;

// A gunshot is loud enough to hear well past the range you could actually
// see it happen. This is deliberately close to the map's full diagonal
// (2400x1600 -> ~2884px) so it reads as "audible pretty much anywhere" —
// the client fades the volume with distance, so map-wide reach doesn't
// mean it's map-wide *loud*, just that nobody is flatly deaf to it.
const GUNSHOT_HEARING_RANGE = 2000;

export const PHASE = {
  LOBBY: 'lobby',
  COUNTDOWN: 'countdown',
  PHASE1: 'phase1',
  PHASE2: 'phase2',
  ENDED: 'ended',
} as const;

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export class GameRoom {
  private io: Server;
  players: Map<string, Player> = new Map();
  phase: Phase = PHASE.LOBBY;
  phase1Ms: number = DEFAULT_PHASE1_MS;
  phaseEndsAt: number | null = null;
  countdownEndsAt: number | null = null;
  resultsEndsAt: number | null = null;
  winner: Winner = null;
  chatLog: ChatMessage[] = [];
  private lastTick: number = Date.now();
  private tickHandle: NodeJS.Timeout;

  constructor(io: Server) {
    this.io = io;
    this.tickHandle = setInterval(() => this.tick(), TICK_MS);
  }

  // ---------- player lifecycle ----------

  addPlayer(socketId: string, name: string): Player {
    const cleanName = String(name || 'Player').trim().slice(0, 16) || 'Player';
    const inMatch = this.phase !== PHASE.LOBBY;
    const player: Player = {
      id: socketId,
      name: cleanName,
      role: inMatch ? 'spectator' : null,
      ready: false,
      x: 0,
      y: 0,
      hp: MAX_HP,
      alive: true,
      connected: true,
      input: { up: false, down: false, left: false, right: false, aimAngle: 0 },
      lastAttackAt: 0,
      joinedDuringMatch: inMatch,
      flashlightOn: true,
      ammo: REVOLVER_CAPACITY,
      reloadEndsAt: null,
    };
    const spawn = mapMod.randomSpawnPoint(PLAYER_RADIUS);
    player.x = spawn.x;
    player.y = spawn.y;
    this.players.set(socketId, player);
    this.systemChat(`${cleanName} joined${inMatch ? ' (spectating this round)' : ''}.`);
    this.broadcastLobbyIfNeeded();
    return player;
  }

  removePlayer(socketId: string): void {
    const p = this.players.get(socketId);
    if (!p) return;
    this.players.delete(socketId);
    this.systemChat(`${p.name} left.`);
    // If the seeker leaves mid-match, treat it as the seeker going down.
    if (this.phase === PHASE.PHASE1 || this.phase === PHASE.PHASE2) {
      if (p.role === 'seeker') {
        this.endMatch('hiders', 'The Seeker disconnected.');
      } else if (p.role === 'hider' && p.alive) {
        p.alive = false;
        this.checkHiderWinCondition();
      }
    }
    this.broadcastLobbyIfNeeded();
  }

  setReady(socketId: string, ready: boolean): void {
    const p = this.players.get(socketId);
    if (!p || this.phase !== PHASE.LOBBY) return;
    p.ready = !!ready;
    this.maybeStartCountdown();
    this.broadcastLobbyIfNeeded();
  }

  setInput(socketId: string, input: Partial<InputState> | undefined): void {
    const p = this.players.get(socketId);
    if (!p || !input) return;
    p.input.up = !!input.up;
    p.input.down = !!input.down;
    p.input.left = !!input.left;
    p.input.right = !!input.right;
    if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
      p.input.aimAngle = input.aimAngle;
    }
    // Analog joystick vector (touch controls). Only trust finite numbers;
    // anything else and we fall back to the boolean directions above.
    if (typeof input.moveX === 'number' && Number.isFinite(input.moveX) &&
        typeof input.moveY === 'number' && Number.isFinite(input.moveY)) {
      p.input.moveX = clamp(input.moveX, -1, 1);
      p.input.moveY = clamp(input.moveY, -1, 1);
    } else {
      p.input.moveX = null;
      p.input.moveY = null;
    }
  }

  /** Flips a player's flashlight. Works in the lobby too (harmless there)
   *  so the toggle can be wired to one button/key regardless of phase. */
  toggleFlashlight(socketId: string): void {
    const p = this.players.get(socketId);
    if (!p) return;
    p.flashlightOn = !p.flashlightOn;
  }

  setPhase1Duration(minutes: number): void {
    const ms = clamp(Number(minutes) || 7, 1, 60) * 60 * 1000;
    this.phase1Ms = ms;
  }

  // ---------- lobby / countdown ----------

  private eligiblePlayers(): Player[] {
    return [...this.players.values()].filter((p) => p.connected && !p.joinedDuringMatch);
  }

  private maybeStartCountdown(): void {
    if (this.phase !== PHASE.LOBBY) return;
    const eligible = this.eligiblePlayers();
    if (eligible.length >= MIN_PLAYERS && eligible.every((p) => p.ready)) {
      this.phase = PHASE.COUNTDOWN;
      this.countdownEndsAt = Date.now() + COUNTDOWN_MS;
      this.systemChat(`All players ready. Match starts in ${COUNTDOWN_MS / 1000}s...`);
    }
  }

  private beginMatch(): void {
    const participants = this.eligiblePlayers();
    const seekerIdx = Math.floor(Math.random() * participants.length);
    participants.forEach((p, i) => {
      p.role = i === seekerIdx ? 'seeker' : 'hider';
      p.alive = true;
      p.hp = MAX_HP;
      p.lastAttackAt = 0;
      p.flashlightOn = true;
      p.ammo = REVOLVER_CAPACITY;
      p.reloadEndsAt = null;
      const spawn = mapMod.randomSpawnPoint(PLAYER_RADIUS);
      p.x = spawn.x;
      p.y = spawn.y;
    });
    // Anyone who joined mid-previous-match spectates this round too — they'll
    // become eligible once we return to the lobby.
    for (const p of this.players.values()) {
      if (p.joinedDuringMatch) p.role = 'spectator';
    }
    this.winner = null;
    this.phase = PHASE.PHASE1;
    this.phaseEndsAt = Date.now() + this.phase1Ms;
    const seeker = participants[seekerIdx];
    this.systemChat(`${seeker.name} is the Seeker! Hiders, find cover — the hunt is on.`);
  }

  // ---------- combat ----------

  /** Does this player currently have a gun in hand? The Seeker always does;
   *  a Hider only picks one up once phase 2 starts (before that, phase 1
   *  Hiders are still on flashlight melee). */
  private hasGun(p: Player): boolean {
    return p.role === 'seeker' || (p.role === 'hider' && this.phase === PHASE.PHASE2);
  }

  private startReload(p: Player, now: number): void {
    p.reloadEndsAt = now + REVOLVER_RELOAD_MS;
    this.io.to(p.id).emit('effect', { type: 'reload', x: p.x, y: p.y });
  }

  attack(socketId: string): void {
    const p = this.players.get(socketId);
    if (!p || !p.alive || p.role === 'spectator') return;
    if (this.phase !== PHASE.PHASE1 && this.phase !== PHASE.PHASE2) return;
    const now = Date.now();

    if (this.hasGun(p)) {
      if (p.reloadEndsAt !== null) {
        // Mid-reload trigger pulls just click uselessly — no cooldown gate
        // needed since the reload itself is a much longer window.
        this.io.to(p.id).emit('effect', { type: 'empty-click', x: p.x, y: p.y });
        return;
      }
      if (now - p.lastAttackAt < GUN_COOLDOWN_MS) return;
      if (p.ammo <= 0) {
        // Shouldn't normally happen (we auto-reload the instant the cylinder
        // empties below), but guard against it anyway.
        this.io.to(p.id).emit('effect', { type: 'empty-click', x: p.x, y: p.y });
        this.startReload(p, now);
        return;
      }
      p.lastAttackAt = now;
      p.ammo -= 1;
      this.resolveGunShot(p);
      if (p.ammo <= 0) this.startReload(p, now);
    } else if (p.role === 'hider') {
      // Phase 1 only now — flashlight melee, before anyone has a gun.
      if (now - p.lastAttackAt < FLASHLIGHT_COOLDOWN_MS) return;
      p.lastAttackAt = now;
      this.resolveMeleeSwing(p);
    }
  }

  /** Fires `shooter`'s gun at whichever role is their opposition (Seeker
   *  shoots Hiders; a phase-2 Hider shoots the Seeker) — the same mechanic
   *  either way, just mirrored per-role vision ranges so a shot still only
   *  reaches as far as that shooter could actually see. */
  private resolveGunShot(shooter: Player): void {
    const isSeeker = shooter.role === 'seeker';
    const targetRole: Role = isSeeker ? 'hider' : 'seeker';
    const angle = shooter.input.aimAngle;
    // With the flashlight off you're aiming blind past arm's reach — the
    // gun's effective range collapses to the same short ambient bubble
    // everyone always has, and (since that bubble is omnidirectional, same
    // as the vision check) there's no narrow aiming cone either.
    const usingLight = shooter.flashlightOn;
    const ambient = isSeeker ? SEEKER_AMBIENT_VISION : HIDER_AMBIENT_VISION;
    const litRange = isSeeker ? GUN_RANGE : HIDER_FLASHLIGHT_RANGE;
    const effectiveRange = usingLight ? litRange : ambient;
    let best: Player | null = null;
    let bestDist = Infinity;
    for (const target of this.players.values()) {
      if (target.role !== targetRole || !target.alive) continue;
      const dx = target.x - shooter.x;
      const dy = target.y - shooter.y;
      const dist = Math.hypot(dx, dy);
      if (dist > effectiveRange) continue;
      if (usingLight) {
        const targetAngle = Math.atan2(dy, dx);
        if (angleDiff(targetAngle, angle) > GUN_HALF_ANGLE) continue;
      }
      if (!mapMod.hasLineOfSight(shooter.x, shooter.y, target.x, target.y)) continue;
      if (dist < bestDist) {
        bestDist = dist;
        best = target;
      }
    }
    // Muzzle flash / tracer, shown to anyone who can currently see the
    // shooter. The *bang*, though, travels much further than that — see
    // emitGunshot().
    const trace = mapMod.castRay(shooter.x, shooter.y, angle, effectiveRange);
    this.emitGunshot(shooter, trace.x, trace.y);
    if (best) {
      best.hp = clamp(best.hp - GUN_DAMAGE, 0, MAX_HP);
      const killed = best.hp <= 0;
      this.emitVisibleEffect(best.x, best.y, {
        type: killed ? 'kill' : 'hit',
        role: best.role as 'seeker' | 'hider',
        id: best.id,
        x: best.x,
        y: best.y,
        hp: best.hp,
      });
      if (killed) {
        best.alive = false;
        if (isSeeker) {
          this.systemChat(`${best.name} was found and killed by the Seeker.`);
          this.checkHiderWinCondition();
        } else {
          this.endMatch('hiders', `${shooter.name} shot the Seeker down!`);
        }
      }
    }
  }

  /** Phase-1-only melee: a Hider's flashlight swing at the Seeker. Once
   *  phase 2 starts, Hiders switch to the ranged gun mechanic above instead
   *  (see hasGun()/attack()) — this never fires after that point. */
  private resolveMeleeSwing(hider: Player): void {
    const seeker = [...this.players.values()].find((p) => p.role === 'seeker');
    if (!seeker || !seeker.alive) return;
    const dx = seeker.x - hider.x;
    const dy = seeker.y - hider.y;
    const dist = Math.hypot(dx, dy);
    this.emitVisibleEffect(hider.x, hider.y, {
      type: 'flashlight-swing',
      x: hider.x,
      y: hider.y,
      angle: hider.input.aimAngle,
    });
    if (dist > MELEE_RANGE) return;
    const targetAngle = Math.atan2(dy, dx);
    if (angleDiff(targetAngle, hider.input.aimAngle) > MELEE_HALF_ANGLE) return;
    if (!mapMod.hasLineOfSight(hider.x, hider.y, seeker.x, seeker.y)) return;
    seeker.hp = clamp(seeker.hp - FLASHLIGHT_DAMAGE, 0, MAX_HP);
    const killed = seeker.hp <= 0;
    this.emitVisibleEffect(seeker.x, seeker.y, {
      type: killed ? 'kill' : 'hit',
      role: 'seeker',
      id: seeker.id,
      x: seeker.x,
      y: seeker.y,
      hp: seeker.hp,
    });
    if (killed) {
      seeker.alive = false;
      this.endMatch('hiders', `${seeker.name} the Seeker was taken down!`);
    }
  }

  private checkHiderWinCondition(): void {
    const hiders = [...this.players.values()].filter((p) => p.role === 'hider');
    if (hiders.length > 0 && hiders.every((h) => !h.alive)) {
      this.endMatch('seeker', 'All hiders were found. The Seeker wins.');
    }
  }

  private endMatch(winner: Winner, reason: string): void {
    if (this.phase === PHASE.ENDED) return;
    this.winner = winner;
    this.phase = PHASE.ENDED;
    this.resultsEndsAt = Date.now() + RESULTS_MS;
    this.systemChat(reason);

    for (const p of this.players.values()) {
      if (p.role !== 'seeker' && p.role !== 'hider') continue;
      const won = winner === p.role || (winner === 'hiders' && p.role === 'hider');
      stats.recordMatchResult(p.name, p.role, won);
    }
  }

  private resetToLobby(): void {
    this.phase = PHASE.LOBBY;
    this.winner = null;
    this.countdownEndsAt = null;
    this.phaseEndsAt = null;
    this.resultsEndsAt = null;
    for (const p of this.players.values()) {
      p.ready = false;
      p.role = null;
      p.alive = true;
      p.hp = MAX_HP;
      p.joinedDuringMatch = false;
      p.flashlightOn = true;
      p.ammo = REVOLVER_CAPACITY;
      p.reloadEndsAt = null;
      const spawn = mapMod.randomSpawnPoint(PLAYER_RADIUS);
      p.x = spawn.x;
      p.y = spawn.y;
    }
  }

  // ---------- chat ----------

  chat(socketId: string, text: string): void {
    const p = this.players.get(socketId);
    if (!p) return;
    const clean = String(text || '').slice(0, 240).trim();
    if (!clean) return;
    const msg: ChatMessage = { from: p.name, text: clean, system: false, ts: Date.now() };
    this.chatLog.push(msg);
    if (this.chatLog.length > 200) this.chatLog.shift();
    this.io.emit('chat', msg);
  }

  private systemChat(text: string): void {
    const msg: ChatMessage = { from: 'System', text, system: true, ts: Date.now() };
    this.chatLog.push(msg);
    if (this.chatLog.length > 200) this.chatLog.shift();
    this.io.emit('chat', msg);
  }

  // ---------- vision ----------

  /**
   * Can `viewer` currently see `target`? Three independent ways to spot
   * someone, any one of which is enough:
   *
   *  1. Ambient vision — a short, always-on, omnidirectional bubble (your
   *     eyes adjusting to the dark). Unaffected by anyone's flashlight.
   *  2. Viewer's own flashlight cone, lit up in front of them — the
   *     original mechanic. Only active if the viewer's light is on.
   *  3. Target's flashlight glow — a real light source is visible from a
   *     distance in any direction, whether or not you're looking straight
   *     at it. This is what lets a Hider spot the Seeker's light coming
   *     (or a Seeker notice a careless Hider) even outside the viewer's own
   *     narrow cone. Only active if the *target's* light is on.
   */
  private canSee(viewer: Player, target: Player): boolean {
    return this.visibilityKind(viewer, target) !== 'none';
  }

  /** True only when the *sole* reason `viewer` can see `target` is that
   *  `target`'s own flashlight is on and glowing — i.e. viewer isn't close
   *  enough for ambient vision, and isn't aiming their own lit flashlight at
   *  them either. Lets the client render these sightings very differently
   *  from a real, direct spotting: a glimpse of someone's light in the dark,
   *  not a clear view of the person. */
  private isGlowOnly(viewer: Player, target: Player): boolean {
    return this.visibilityKind(viewer, target) === 'glow';
  }

  /**
   * Classifies *how* (if at all) `viewer` can currently see `target` — same
   * three mechanisms described above, just exposed individually instead of
   * collapsed into one boolean, so callers can tell a full, direct sighting
   * (ambient bubble or the viewer's own lit cone landing on them) apart from
   * a glow-only one (only visible because the target's own light is on).
   */
  private visibilityKind(viewer: Player, target: Player): 'self' | 'ambient' | 'cone' | 'glow' | 'none' {
    if (viewer.id === target.id) return 'self';
    const dx = target.x - viewer.x;
    const dy = target.y - viewer.y;
    const dist = Math.hypot(dx, dy);

    const ambient = viewer.role === 'seeker' ? SEEKER_AMBIENT_VISION : HIDER_AMBIENT_VISION;
    if (dist <= ambient) {
      return mapMod.hasLineOfSight(viewer.x, viewer.y, target.x, target.y) ? 'ambient' : 'none';
    }

    if (!mapMod.hasLineOfSight(viewer.x, viewer.y, target.x, target.y)) return 'none';

    if (viewer.flashlightOn) {
      const range = viewer.role === 'seeker' ? SEEKER_FLASHLIGHT_RANGE : HIDER_FLASHLIGHT_RANGE;
      const halfAngle = viewer.role === 'seeker' ? SEEKER_FLASHLIGHT_HALF_ANGLE : HIDER_FLASHLIGHT_HALF_ANGLE;
      const targetAngle = Math.atan2(dy, dx);
      if (dist <= range && angleDiff(targetAngle, viewer.input.aimAngle) <= halfAngle) return 'cone';
    }

    if (target.flashlightOn) {
      const glowRange = target.role === 'seeker' ? SEEKER_FLASHLIGHT_RANGE : HIDER_FLASHLIGHT_RANGE;
      if (dist <= glowRange) return 'glow';
    }

    return 'none';
  }

  /**
   * A gunshot has two independent "radii": how far you can *see* it (the
   * muzzle flash + tracer line, blocked by walls, gated by the same
   * ambient/flashlight vision ranges as everything else) and how far you can
   * *hear* it (a loud bang, not blocked by walls, reaching everyone within
   * GUNSHOT_HEARING_RANGE). Anyone in the first group gets the full payload
   * (endX/endY so the client can draw the tracer). Anyone in the second
   * group but not the first gets `heardOnly: true` and no endX/endY — the
   * client uses that to play a distance-scaled bang without drawing
   * anything, so the sound doesn't leak a visual through walls.
   */
  private emitGunshot(seeker: Player, traceEndX: number, traceEndY: number): void {
    for (const viewer of this.players.values()) {
      if (!viewer.connected) continue;
      const isSpectator = viewer.role === 'spectator' || !viewer.alive;
      const dist = Math.hypot(seeker.x - viewer.x, seeker.y - viewer.y);

      let canSeeIt = isSpectator;
      if (!canSeeIt) {
        const ambient = viewer.role === 'seeker' ? SEEKER_AMBIENT_VISION : HIDER_AMBIENT_VISION;
        const range = viewer.flashlightOn
          ? (viewer.role === 'seeker' ? SEEKER_FLASHLIGHT_RANGE : HIDER_FLASHLIGHT_RANGE)
          : ambient;
        canSeeIt = dist <= range && mapMod.hasLineOfSight(viewer.x, viewer.y, seeker.x, seeker.y);
      }

      if (canSeeIt) {
        this.io.to(viewer.id).emit('effect', {
          type: 'gunshot',
          x: seeker.x,
          y: seeker.y,
          endX: traceEndX,
          endY: traceEndY,
        });
      } else if (!isSpectator && dist <= GUNSHOT_HEARING_RANGE) {
        this.io.to(viewer.id).emit('effect', {
          type: 'gunshot',
          x: seeker.x,
          y: seeker.y,
          heardOnly: true,
        });
      }
    }
  }

  private emitVisibleEffect(atX: number, atY: number, payload: EffectPayload): void {
    for (const viewer of this.players.values()) {
      if (!viewer.connected) continue;
      const isSpectator = viewer.role === 'spectator' || !viewer.alive;
      let visible = isSpectator;
      if (!visible) {
        const dist = Math.hypot(atX - viewer.x, atY - viewer.y);
        const ambient = viewer.role === 'seeker' ? SEEKER_AMBIENT_VISION : HIDER_AMBIENT_VISION;
        const range = viewer.flashlightOn
          ? (viewer.role === 'seeker' ? SEEKER_FLASHLIGHT_RANGE : HIDER_FLASHLIGHT_RANGE)
          : ambient;
        visible = dist <= range && mapMod.hasLineOfSight(viewer.x, viewer.y, atX, atY);
      }
      if (visible) this.io.to(viewer.id).emit('effect', payload);
    }
  }

  // ---------- tick ----------

  private tick(): void {
    const now = Date.now();

    if (this.phase === PHASE.COUNTDOWN) {
      if (this.countdownEndsAt !== null && now >= this.countdownEndsAt) this.beginMatch();
    } else if (this.phase === PHASE.PHASE1 || this.phase === PHASE.PHASE2) {
      const dt = Math.min(0.1, (now - this.lastTick) / 1000);
      this.updateMovement(dt);
      this.updateReloads(now);
      if (this.phase === PHASE.PHASE1 && this.phaseEndsAt !== null && now >= this.phaseEndsAt) {
        this.phase = PHASE.PHASE2;
        this.phaseEndsAt = now + PHASE2_SAFETY_CAP_MS;
        // Hiders are picking up a gun for the first time this round — hand
        // them a full cylinder and clear any leftover melee cooldown so the
        // switch doesn't feel like it costs them their first shot.
        for (const p of this.players.values()) {
          if (p.role !== 'hider') continue;
          p.ammo = REVOLVER_CAPACITY;
          p.reloadEndsAt = null;
          p.lastAttackAt = 0;
        }
        this.systemChat('7 minutes are up! Hiders have armed themselves with revolvers.');
      } else if (this.phase === PHASE.PHASE2 && this.phaseEndsAt !== null && now >= this.phaseEndsAt) {
        this.endMatch('hiders', 'The hiders survived the hunt!');
      }
    } else if (this.phase === PHASE.ENDED) {
      if (this.resultsEndsAt !== null && now >= this.resultsEndsAt) this.resetToLobby();
    }

    this.lastTick = now;
    this.broadcastState();
  }

  private updateMovement(dt: number): void {
    for (const p of this.players.values()) {
      if (p.role !== 'seeker' && p.role !== 'hider') continue;
      if (!p.alive) continue;
      const speed = p.role === 'seeker' ? SEEKER_SPEED : HIDER_SPEED;
      let dx = 0;
      let dy = 0;
      let magnitude = 1; // keyboard input is always full-speed once a key is down

      if (p.input.moveX != null && p.input.moveY != null) {
        // Analog touch-joystick vector. Deflection scales speed (a light
        // nudge on the stick walks, pushing it to the edge runs) instead of
        // snapping straight to full speed like a keyboard key does.
        dx = p.input.moveX;
        dy = p.input.moveY;
        magnitude = Math.min(1, Math.hypot(dx, dy));
      } else {
        if (p.input.up) dy -= 1;
        if (p.input.down) dy += 1;
        if (p.input.left) dx -= 1;
        if (p.input.right) dx += 1;
      }

      if (dx !== 0 || dy !== 0) {
        const len = Math.hypot(dx, dy);
        dx = (dx / len) * speed * magnitude * dt;
        dy = (dy / len) * speed * magnitude * dt;
        const resolved = mapMod.resolveCircleCollisions(p.x + dx, p.y + dy, PLAYER_RADIUS);
        p.x = resolved.x;
        p.y = resolved.y;
      }
    }
  }

  /** Finishes any reload whose timer has run out — refills the cylinder and
   *  clears the reload flag so attack() lets them fire again. */
  private updateReloads(now: number): void {
    for (const p of this.players.values()) {
      if (p.reloadEndsAt !== null && now >= p.reloadEndsAt) {
        p.ammo = REVOLVER_CAPACITY;
        p.reloadEndsAt = null;
      }
    }
  }

  // ---------- state broadcast ----------

  private hiderListPayload(): HiderListEntry[] {
    return [...this.players.values()]
      .filter((p) => p.role === 'hider' || (p.joinedDuringMatch === false && this.phase === PHASE.LOBBY && p.role === null))
      .map((p) => ({ name: p.name, alive: p.alive }));
  }

  private broadcastLobbyIfNeeded(): void {
    if (this.phase === PHASE.LOBBY) this.broadcastState();
  }

  private publicPlayerSummary(): PublicPlayerSummary[] {
    return [...this.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      ready: p.ready,
      role: p.role,
      connected: p.connected,
    }));
  }

  private broadcastState(): void {
    const now = Date.now();
    const base = {
      phase: this.phase,
      countdownRemainingMs: this.phase === PHASE.COUNTDOWN && this.countdownEndsAt !== null ? Math.max(0, this.countdownEndsAt - now) : null,
      phaseRemainingMs: (this.phase === PHASE.PHASE1 || this.phase === PHASE.PHASE2) && this.phaseEndsAt !== null ? Math.max(0, this.phaseEndsAt - now) : null,
      phase1DurationMs: this.phase1Ms,
      resultsRemainingMs: this.phase === PHASE.ENDED && this.resultsEndsAt !== null ? Math.max(0, this.resultsEndsAt - now) : null,
      winner: this.winner,
      lobby: this.phase === PHASE.LOBBY ? this.publicPlayerSummary() : null,
      hiderList: this.phase !== PHASE.LOBBY ? this.hiderListPayload() : null,
      mapSize: { w: mapMod.WORLD_W, h: mapMod.WORLD_H },
      walls: mapMod.walls,
    };

    for (const viewer of this.players.values()) {
      if (!viewer.connected) continue;
      const visiblePlayers: FullPlayerView[] = [];
      const isSpectatorView =
        viewer.role === 'spectator' ||
        (!!viewer.role && !viewer.alive) ||
        this.phase === PHASE.ENDED ||
        this.phase === PHASE.LOBBY ||
        this.phase === PHASE.COUNTDOWN;
      for (const other of this.players.values()) {
        if (other.role !== 'seeker' && other.role !== 'hider') continue;
        if (other.id === viewer.id) {
          visiblePlayers.push(this.fullPlayerView(other, false));
          continue;
        }
        if (isSpectatorView) {
          // Spectators/eliminated viewers get an omniscient view — nothing
          // is being "glimpsed", so never mark these glow-only.
          visiblePlayers.push(this.fullPlayerView(other, false));
        } else if (this.canSee(viewer, other)) {
          visiblePlayers.push(this.fullPlayerView(other, this.isGlowOnly(viewer, other)));
        }
      }
      const self = this.players.get(viewer.id);
      const payload: StateBroadcast = {
        ...base,
        self: self ? this.fullPlayerView(self, false) : null,
        players: visiblePlayers,
      };
      this.io.to(viewer.id).emit('state', payload);
    }
  }

  private fullPlayerView(p: Player, glowOnly: boolean): FullPlayerView {
    return {
      id: p.id,
      name: p.name,
      role: p.role,
      x: p.x,
      y: p.y,
      hp: p.hp,
      alive: p.alive,
      aimAngle: p.input.aimAngle,
      flashlightOn: p.flashlightOn,
      glowOnly,
      ammo: p.ammo,
      reloadRemainingMs: p.reloadEndsAt !== null ? Math.max(0, p.reloadEndsAt - Date.now()) : null,
    };
  }

  destroy(): void {
    clearInterval(this.tickHandle);
  }
}
