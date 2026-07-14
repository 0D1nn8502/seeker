/**
 * Simple JSON-file backed player stats store, keyed by lowercased username so
 * "Alice" and "alice" share one record. Good enough for a local/LAN prototype
 * — swap this module out for a real database later without touching game.ts,
 * since it only talks to the rest of the app through getStats/recordMatchResult.
 */
import fs from 'fs';
import path from 'path';
import type { PlayerStats } from './types';

// Resolve relative to the project root (process.cwd()) rather than __dirname,
// so this keeps working the same way whether we're run from source or from
// the compiled dist/ output.
const DATA_DIR = path.join(process.cwd(), 'data');
const DATA_FILE = path.join(DATA_DIR, 'stats.json');

let cache: Record<string, PlayerStats> = {};
let saveTimer: NodeJS.Timeout | null = null;

function load(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DATA_FILE)) {
      cache = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } else {
      cache = {};
      persist();
    }
  } catch (err) {
    console.error('[stats] failed to load, starting fresh:', (err as Error).message);
    cache = {};
  }
}

function persist(): void {
  // Debounce writes slightly so bursts of match-end updates don't hammer disk.
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(cache, null, 2));
    } catch (err) {
      console.error('[stats] failed to persist:', (err as Error).message);
    }
  }, 150);
}

function blankStats(displayName: string): PlayerStats {
  return {
    name: displayName,
    matchesPlayed: 0,
    wins: 0,
    seeker: { played: 0, won: 0 },
    hider: { played: 0, won: 0 },
  };
}

function key(username: string): string {
  return String(username || '').trim().toLowerCase();
}

export function getStats(username: string): PlayerStats {
  const k = key(username);
  if (!k) return blankStats(username || 'unknown');
  if (!cache[k]) cache[k] = blankStats(username);
  return cache[k];
}

export function recordMatchResult(username: string, role: 'seeker' | 'hider', won: boolean): PlayerStats | undefined {
  const k = key(username);
  if (!k) return undefined;
  if (!cache[k]) cache[k] = blankStats(username);
  const s = cache[k];
  s.name = username; // keep latest-cased display name
  s.matchesPlayed += 1;
  if (won) s.wins += 1;
  if (role === 'seeker') {
    s.seeker.played += 1;
    if (won) s.seeker.won += 1;
  } else {
    s.hider.played += 1;
    if (won) s.hider.won += 1;
  }
  persist();
  return s;
}

load();
