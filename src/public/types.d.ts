/**
 * Ambient (global) type declarations shared across the client scripts.
 *
 * Deliberately *not* using `export`/`import`: tsconfig.client.json compiles
 * with `module: "none"` so sprites.ts, sound.ts, and client.ts stay plain
 * <script> tags sharing one global scope in the browser (same as the old
 * plain-JS version) — no bundler, no <script type="module">. Declarations
 * in a `.d.ts` file without `export` are automatically visible everywhere
 * in this program, which is exactly what we want here.
 *
 * These mirror src/server/types.ts by hand (kept deliberately simple rather
 * than sharing a module across two differently-configured tsconfigs).
 */

type Role = 'seeker' | 'hider' | 'spectator' | null;
type Phase = 'lobby' | 'countdown' | 'phase1' | 'phase2' | 'ended';
type Winner = 'seeker' | 'hiders' | null;

type WallKind = 'boundary' | 'wall' | 'furniture' | 'yard';
type PropVariant =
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

interface WallRect {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: WallKind;
  variant?: PropVariant;
}

interface PlayerView {
  id: string;
  name: string;
  role: Role;
  x: number;
  y: number;
  hp: number;
  alive: boolean;
  aimAngle: number;
  flashlightOn: boolean;
  /** True when the only reason we can see this player is their own
   *  flashlight glowing — not a real, direct sighting. Rendered as a
   *  bright beam + a small dim glimpse of them, not a full clear view. */
  glowOnly: boolean;
  /** Rounds left in the cylinder — meaningful only while this player has a
   *  gun (Seeker always; Hider only in phase 2). Drives the ammo HUD. */
  ammo: number;
  /** Milliseconds left on an in-progress reload, or null if not reloading. */
  reloadRemainingMs: number | null;
}

interface HiderListEntry {
  name: string;
  alive: boolean;
}

interface LobbyPlayer {
  id: string;
  name: string;
  ready: boolean;
  role: Role;
  connected: boolean;
}

interface StateBroadcast {
  phase: Phase;
  countdownRemainingMs: number | null;
  phaseRemainingMs: number | null;
  phase1DurationMs: number;
  resultsRemainingMs: number | null;
  winner: Winner;
  lobby: LobbyPlayer[] | null;
  hiderList: HiderListEntry[] | null;
  mapSize: { w: number; h: number };
  walls: WallRect[];
  self: PlayerView | null;
  players: PlayerView[];
}

interface ChatMessage {
  from: string;
  text: string;
  system: boolean;
  ts: number;
}

interface EffectPayload {
  type: 'gunshot' | 'hit' | 'kill' | 'flashlight-swing' | 'reload' | 'empty-click';
  x: number;
  y: number;
  endX?: number;
  endY?: number;
  id?: string;
  role?: 'seeker' | 'hider';
  hp?: number;
  angle?: number;
  heardOnly?: boolean;
}

interface RoleStats {
  played: number;
  won: number;
}

interface PlayerStats {
  name: string;
  matchesPlayed: number;
  wins: number;
  seeker: RoleStats;
  hider: RoleStats;
}

interface JoinAck {
  ok: boolean;
  id: string;
  myStats: PlayerStats;
}

/** Minimal shape of the socket.io client instance — just enough surface for
 *  what client.ts actually calls. The real client library is loaded at
 *  runtime from the server's own `/socket.io/socket.io.js` (see index.html),
 *  not from an npm package, so this is a hand-written ambient declaration
 *  rather than the full `socket.io-client` types. */
interface SeekerSocket {
  id: string;
  on(event: string, cb: (...args: any[]) => void): void;
  emit(event: string, ...args: any[]): void;
}

declare const io: (opts?: Record<string, unknown>) => SeekerSocket;
