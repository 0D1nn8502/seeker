/**
 * Shared type definitions for the Seeker server.
 *
 * These describe the *shape* of the authoritative game state and the wire
 * payloads sent to clients. Keeping them in one place makes it much easier
 * to change the game later: touch a type here, and TypeScript will point out
 * every place that now needs updating.
 */

/** What a connected player currently is. `null` means "not assigned yet"
 *  (still in the lobby, before roles are handed out for the match). */
export type Role = 'seeker' | 'hider' | 'spectator' | null;

/** The match state machine. See game.ts for the transitions between these. */
export type Phase = 'lobby' | 'countdown' | 'phase1' | 'phase2' | 'ended';

export type Winner = 'seeker' | 'hiders' | null;

/** What kind of obstacle a WallRect represents — purely cosmetic (collision
 *  and line-of-sight treat every wall identically regardless of kind), but
 *  lets the client render an abandoned-office theme instead of one flat
 *  color for every rect: the outer shell reads as crumbling exterior
 *  concrete, interior partitions as damaged drywall, and 'furniture'/'yard'
 *  obstacles get an actual prop icon (see PropVariant). */
export type WallKind = 'boundary' | 'wall' | 'furniture' | 'yard';

/** Which specific prop to draw for a 'furniture' or 'yard' obstacle. Ignored
 *  for 'boundary'/'wall' kinds. */
export type PropVariant =
  | 'desk'
  | 'filing-cabinet'
  | 'break-table'
  | 'cubicle'
  | 'server-rack'
  | 'dumpster'
  | 'pallet-stack'
  | 'car-husk'
  | 'planter'
  | 'crate-stack'
  | 'barrel'
  | 'fence-section';

/** An axis-aligned wall segment used for collision + line-of-sight. */
export interface WallRect {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: WallKind;
  variant?: PropVariant;
}

/** The latest movement/aim intent a client has told us about. Applied once
 *  per server tick — the server is authoritative over the resulting position. */
export interface InputState {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  /** Radians, atan2-style, in world space. */
  aimAngle: number;
  /** Analog movement vector from a touch joystick, each in [-1, 1]. When
   *  present (non-null), the server uses this directly instead of the
   *  up/down/left/right booleans — lets touch players move at any angle
   *  and speed instead of snapping to 8 directions like keyboard input. */
  moveX?: number | null;
  moveY?: number | null;
}

/** Full internal server-side record for a connected player. Not sent to
 *  clients directly — see `FullPlayerView` / `PublicPlayerSummary` below for
 *  the trimmed shapes that actually go over the wire. */
export interface Player {
  id: string;
  name: string;
  role: Role;
  ready: boolean;
  x: number;
  y: number;
  hp: number;
  alive: boolean;
  connected: boolean;
  input: InputState;
  lastAttackAt: number;
  /** True if this player joined while a match was already running — they
   *  spectate until the next lobby round rather than jumping into play. */
  joinedDuringMatch: boolean;
  /** Flashlight defaults on. Toggling it off shrinks your own vision to
   *  short-range ambient only, but also makes you much harder for others to
   *  spot — see GameRoom.canSee(). */
  flashlightOn: boolean;
  /** Rounds left in the cylinder — only meaningful while this player
   *  actually has a gun (the Seeker always; a Hider only once phase 2
   *  starts). Resets to REVOLVER_CAPACITY on reload/round start. */
  ammo: number;
  /** Date.now()-based timestamp when an in-progress reload finishes, or
   *  null if not currently reloading. */
  reloadEndsAt: number | null;
}

export interface RoleStats {
  played: number;
  won: number;
}

/** Persisted per-player record, keyed by lowercased name in stats.ts. */
export interface PlayerStats {
  name: string;
  matchesPlayed: number;
  wins: number;
  seeker: RoleStats;
  hider: RoleStats;
}

export interface ChatMessage {
  from: string;
  text: string;
  system: boolean;
  ts: number;
}

/** One-shot visual/audio cues pushed to clients who could plausibly see them
 *  (server-side vision-gated, so this never leaks a hidden player's position). */
export interface EffectPayload {
  type: 'gunshot' | 'hit' | 'kill' | 'flashlight-swing' | 'reload' | 'empty-click';
  x: number;
  y: number;
  /** Only present on 'gunshot' — where the trace/tracer ends. */
  endX?: number;
  endY?: number;
  /** Target's socket id, present on 'hit' / 'kill' so a client can tell if
   *  *it* was the one hit (for screen-flash, sound, etc). */
  id?: string;
  role?: 'seeker' | 'hider';
  /** Target's hp after the hit, present on 'hit' / 'kill'. */
  hp?: number;
  /** Swing facing angle, present on the melee swing effects. */
  angle?: number;
  /** Present on 'gunshot' when this recipient is outside the shooter's own
   *  lit vision range/cone but within earshot — a gunshot is loud enough to
   *  hear well past the point where you could actually see it happen. The
   *  client uses this to play a distance/pan-scaled bang without drawing
   *  the muzzle flash / tracer (which would otherwise show through walls). */
  heardOnly?: boolean;
}

/** Lobby-only view of a player (no position — nothing to hide, match hasn't
 *  started, but no reason to leak more than name/ready/role either). */
export interface PublicPlayerSummary {
  id: string;
  name: string;
  ready: boolean;
  role: Role;
  connected: boolean;
}

/** What the "Hiders" side panel shows — name + eliminated flag, never a
 *  position, so it can safely be sent to every client regardless of vision. */
export interface HiderListEntry {
  name: string;
  alive: boolean;
}

/** A player as seen by a particular viewer: only ever included in a state
 *  broadcast if the server has already decided the viewer may see them. */
export interface FullPlayerView {
  id: string;
  name: string;
  role: Role;
  x: number;
  y: number;
  hp: number;
  alive: boolean;
  aimAngle: number;
  /** So the client can draw a visible glow around anyone whose light is on
   *  — real flashlights are visible from a distance, not just to whoever
   *  they're pointed at. */
  flashlightOn: boolean;
  /** True when the *only* reason this viewer can see this player is that
   *  the player's own flashlight is glowing (not ambient vision, not the
   *  viewer's own lit cone landing on them). The client uses this to render
   *  a much more limited "spotted their light in the dark" view — a bright,
   *  clearly-visible beam plus a small dim glimpse of them — instead of a
   *  full, clear sighting. Always false for `self` and for spectator/
   *  eliminated views, which are omniscient. */
  glowOnly: boolean;
  /** Rounds left in the cylinder, meaningful only while this player actually
   *  has a gun (Seeker always; Hider only in phase 2). Used to drive the
   *  ammo HUD for `self`; not particularly meaningful for other players. */
  ammo: number;
  /** Milliseconds left on an in-progress reload, or null if not reloading —
   *  sent as a countdown rather than a raw timestamp so the client doesn't
   *  need to assume its clock is in sync with the server's. */
  reloadRemainingMs: number | null;
}

/** The full per-socket personalized snapshot sent every server tick. */
export interface StateBroadcast {
  phase: Phase;
  countdownRemainingMs: number | null;
  phaseRemainingMs: number | null;
  phase1DurationMs: number;
  resultsRemainingMs: number | null;
  winner: Winner;
  /** Only populated while phase === 'lobby'. */
  lobby: PublicPlayerSummary[] | null;
  /** Populated any time a match is running or has just ended. */
  hiderList: HiderListEntry[] | null;
  mapSize: { w: number; h: number };
  walls: WallRect[];
  self: FullPlayerView | null;
  players: FullPlayerView[];
}

export interface JoinAck {
  ok: boolean;
  id: string;
  myStats: PlayerStats;
}
