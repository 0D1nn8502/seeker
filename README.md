# Seeker

A dark, fast-paced multiplayer hide-and-hunt game for the browser, set in an abandoned office facility — cubicles, break rooms, and a server room inside; a junk-strewn yard of dumpsters, pallets, and a rusted car husk outside. One player is the Seeker (gun + flashlight); everyone else is a Hider (flashlight only) trying to survive. After 7 minutes, surviving Hiders pick up revolvers of their own and become genuinely dangerous. Every gun in the game is the same 6-shot revolver — 3 solid hits puts either side down, and running dry mid-fight means a real, exposed reload. If the Seeker goes down, hiders win instantly.

Written entirely in TypeScript, with movement tuned to give Hiders a real chance to escape and synthesized sound effects (gunshots, hit grunts, melee whooshes) — no audio files, no image files, everything drawn/generated at runtime.

## Running it

Requirements: [Node.js](https://nodejs.org) 18+.

```bash
cd seeker
npm install   # installs express/socket.io + the TypeScript compiler and type packages
npm run dev   # compiles TypeScript (src/ -> dist/) and starts the server
```

Then open **http://localhost:3000** in a browser. To let friends on the same Wi-Fi/LAN join, share `http://<your-computer's-local-IP>:3000` instead (find your IP with `ipconfig` on Windows or `ifconfig`/`ip a` on Mac/Linux). For anyone outside your network, use a tunnel like `cloudflared tunnel --url http://localhost:3000`.

Everyone who opens the page and enters a name lands in the same lobby. Hit **Ready Up** — the match auto-starts once at least 2 players are ready, picking one Seeker at random.

Optional environment variables:
- `PORT` — server port (default `3000`)
- `PHASE1_MINUTES` — length of the flashlight-only phase before Hiders get revolvers (default `7`)

Example: `PHASE1_MINUTES=3 npm run dev` for 3-minute rounds while testing.

There are three scripts: `npm run build` compiles TypeScript (`src/` → `dist/`) and copies the static HTML/CSS; `npm start` just runs the already-compiled server (`node dist/server/index.js`) — this is what production hosts should call; `npm run dev` does both together (build then start) in one step, which is what you want while actively editing `.ts` files locally.

## Deploying (Render)

Seeker needs a host that keeps a real Node process running and supports WebSockets — Socket.io needs a persistent connection, so this won't work on a plain static-site host or most serverless/edge-function platforms. [Render](https://render.com) fits well: it runs a normal long-lived container, WebSockets work on every plan including the free one, and it can auto-configure itself from the included `render.yaml`.

Render deploys from a GitHub (or GitLab) repo — there's no "upload this folder" CLI step like some other hosts, so:

1. **Push `seeker/` to a new GitHub repo** if you haven't already:
   ```bash
   cd seeker
   git init
   git add .
   git commit -m "Seeker"
   ```
   Then create an empty repo on GitHub and push to it (`git remote add origin <url>`, `git push -u origin main`). The included `.gitignore` already keeps `node_modules/`, `dist/`, and `data/` out of it.
2. **In the [Render dashboard](https://dashboard.render.com), click New → Blueprint**, and pick that repo. Render reads `render.yaml` and pre-fills everything — service type, build command (`npm install && npm run build`), start command (`npm start`), Node version (from `.node-version`). Just confirm and click **Apply**.
   - No `render.yaml`, or want to configure by hand instead? **New → Web Service** → select the repo → set **Build Command** to `npm install && npm run build` and **Start Command** to `npm start` → **Environment**: Node.
3. Render assigns a public `https://<your-service-name>.onrender.com` URL automatically once the first deploy finishes — no extra step to generate one.

**Once it's live:**
- Share the `.onrender.com` URL — anyone who opens it and enters a name lands in the same lobby, from anywhere, not just your LAN.
- Set `PHASE1_MINUTES` under your service's **Environment** tab if you want a different round length than the 7-minute default (`render.yaml` already sets it to `7`); Render supplies `PORT` automatically, so you don't need to set that yourself.
- **The free plan spins down after ~15 minutes of no traffic.** The next person to open the link triggers a cold start that can take 30–60 seconds before the page loads — normal for Render's free tier, not a bug. If that's disruptive for your group, Render's paid "Starter" plan keeps the service always-on.
- **Player stats are not persistent on the free plan.** `data/stats.json` lives on local disk, which free-plan services don't retain across deploys or spin-downs. Render Disks (persistent volumes) are only available on paid plans — if you upgrade and want stats to survive, attach a Disk mounted at `/app/data` (your service → **Disks**); the app already writes there via a relative `data/` path, so no code change is needed.
- The single shared lobby means everyone who connects joins the same match — fine for a group of friends, but if two unrelated groups show up at once they'll end up in the same game. See "Notes / known limits" below.

A `railway.toml` and `Procfile` are also included in case you want to try a different host later (Railway, or any buildpack-style platform that reads a Procfile) — neither interferes with a Render deploy.

## How it plays

- **Movement:** WASD or arrow keys. **Aim:** mouse. **Attack:** left click. **Flashlight:** F to toggle. Both sides move noticeably faster than the original build — Hiders in particular (255 px/s Seeker vs 290 px/s Hider) — so breaking line of sight and juking around cover is a real, reliable option, not just a delay tactic.
- **On a phone or tablet**, touch controls appear automatically: a movement joystick (bottom-left), an aim joystick (bottom-right), a FIRE button, and buttons for flashlight/sound/chat in the HUD. Both joysticks work independently (multi-touch), so you can move and aim at the same time with two thumbs. Landscape is the intended way to play on mobile — everything (touch controls, HUD, HP/ammo) reflows for it, including a compact layout on short landscape screens like a phone held sideways.
- **Seeker:** carries a revolver and a wide, long-range flashlight. Takes 3 solid hits to put a Hider down for good — but you can only shoot what your flashlight or close-range vision reveals. Each hit draws real blood and visibly damages them (sprite gets bloodier/more torn up as their hp drops).
- **Hider (first `PHASE1_MINUTES`):** flashlight only, narrower and shorter range than the Seeker's. You can swing it at the Seeker in melee range for minor chip damage — mostly a nuisance, not a real threat.
- **Hider (after the timer):** picks up a revolver of their own, identical in every way to the Seeker's — same 3-hit kill, same range-by-vision, same 6-shot reload. The fight becomes genuinely mutual instead of one-sided.
- **Flashlights can be switched off**, for anyone, at any time. With it off you fall back to a short, always-on "eyes adjusting to the dark" vision bubble — enough to see (and shoot, or swing) at close range, but nothing at distance. The tradeoff: a light that's on is visible to *everyone* from a real distance, in any direction, not just to whoever's aiming at you — a Hider can spot the Seeker's flashlight coming from across a room the same way the Seeker can spot a careless Hider's. Going dark makes you much harder to find, but also makes you nearly blind. This is enforced server-side like everything else about vision, so it's a genuine tactical choice, not just a visual filter.
- **Both sides track HP** (100, shown as a bar in your HUD) rather than dying in one hit — the Seeker included, so gunfire is a real threat both ways once phase 2 starts.
- **Win conditions:** Seeker wins by eliminating every Hider. Hiders win instantly if the Seeker is killed, or by surviving.
- **Gory feedback, on purpose:** eliminations leave a body and a lasting blood pool where someone fell; non-lethal hits spray blood and darken the character's sprite. A red vignette flashes on your screen when you personally take a hit. Retro pixel-art sprites (drawn on the fly, no image files) replace the old plain circles, with a rotating weapon and a 2-frame walk cycle.
- **Sprites face the way they're moving**, not the way they're aiming — front/back/side silhouettes (hair, a nose bump in profile, one visible eye from the side) are picked from your actual movement direction, so you can walk one way while aiming/shooting another, the way a real person would. Your weapon and flashlight still independently track your aim.
- **Sound**, synthesized entirely in the browser via the Web Audio API (no audio files): a layered gunshot (transient crack, broadband bang, low thump, and a trailing rumble tail), a pitch-descending hit grunt (bigger on a kill), a filtered-noise whoosh on flashlight swings, and revolver-specific cues (a mechanical reload sequence, a dry click if you try to fire empty). There's a mute button (top of the HUD) that remembers your preference between sessions. Gunshots are also audible well beyond the range you could actually see them happen — see "Hearing vs. seeing a gunshot" below.
- **Ammo HUD**: whoever currently has a gun (Seeker always; Hiders once phase 2 starts) sees six rounds under their HP bar, filling in and emptying as they fire, with a pulsing "RELOADING…" label during the ~1.6s reload.
- **Darkness is real, not just visual:** the server only tells your client about players you could actually see (ambient vision, your own flashlight cone, or someone else's flashlight glow, all gated by line of sight through walls) — there's no way to "see through the dark" by inspecting network traffic. A lit flashlight is visible to others from a real distance, in any direction, even if it's not pointed at you — but that sighting is deliberately limited, not a full spotting; see "Spotting a light in the dark" below.
- **Live hider list**, top right, grays out and strikes through names as they're eliminated.
- **Text chat**, collapsed to a small "💬 Chat" pill by default so it doesn't eat gameplay screen space — click it (or press Enter, which also expands it) to open the log and type. Unread messages while collapsed show as a badge count on the pill; sending a message or pressing Escape collapses it again. In the lobby it's just an always-open panel, since there's screen space to spare there.
- **Stats**, shown in the lobby, are saved server-side (`data/stats.json`) per player name: matches played, total wins, and separate played/won counts as Seeker and as Hider.

### The map: an abandoned office

The layout itself (walls, doors, spawn points) is unchanged from earlier versions — this was purely a reskin, so there's no new balance risk. What changed is that every obstacle now knows *what it is* (`kind`: `boundary` / `wall` / `furniture` / `yard`, plus a `variant` for props) instead of the client just drawing one flat purple rectangle for absolutely everything:

- **Exterior shell** reads as crumbling concrete — seam lines plus a couple of deterministic rust/crack streaks per wall.
- **Interior partitions** are damaged drywall — occasional water-stain blotches and peeling-paint chips.
- **The old generic "cover blocks" inside the building are now real furniture**: a desk (with monitor + keyboard), a filing cabinet, a break-room table (complete with coffee-ring stains), a fabric cubicle partition, and a server rack with blinking status-light rows.
- **The yard cover is now abandoned-lot junk**: dumpsters, stacked pallets, a rusted car husk, dead-plant concrete planters, stacked crates, a barrel, and chain-link fence sections.
- **The floor itself is zoned** — the yard is bare cracked ground, the building interior is a distinctly-toned worn tile, and ~55 fixed bits of debris (paper scraps, cracks, grime stains) are scattered across the whole map for texture.

All of this is deterministic (seeded by each wall's own position, or a fixed seed for the floor debris) rather than `Math.random()`-per-frame, so nothing flickers or looks different between two renders of the same wall. Collision and line-of-sight math don't look at `kind`/`variant` at all — purely a rendering-layer change.

### The revolver

Every gun in the game — the Seeker's, and a phase-2 Hider's — is mechanically the same 6-shot revolver, resolved server-side:

- **6 rounds, then a forced reload.** Once the cylinder's empty, the player can't fire again for about 1.6 seconds — long enough to be a real, punishable window if you get caught mid-reload, not so long it feels unfair.
- **Trying to fire during a reload (or somehow with 0 rounds) plays a dry, empty-click sound** instead of doing nothing silently — you get feedback that your trigger pull didn't do what you wanted.
- **Range still follows each side's own vision rules** — a Hider's revolver reaches as far as *their* flashlight/ambient vision allows (shorter than the Seeker's), not the Seeker's longer range; same aiming cone width for both.
- **Hiders start phase 2 with a full cylinder** — the switch from flashlight-melee to revolver happens instantly at the 7-minute mark, with no awkward empty-gun moment.

### Hearing vs. seeing a gunshot

A gunshot has two separate radii server-side. The muzzle flash/tracer is *sight*-gated, same as everything else (your ambient vision or flashlight cone, blocked by walls) — you only see the flash if you could actually see the seeker fire. The *bang* travels much further: any connected player within ~2000px (not blocked by walls, since sound bends around corners in a way flashlight beams don't) hears it, with volume fading smoothly by distance and a left/right pan toward the shooter. If you're in hearing range but outside sight range, you get the sound with no visual — a gunshot echoing from behind a wall you can hear but not see through.

### Spotting a light in the dark

Being spotted only because your flashlight is glowing (not because someone has a direct line on you — their own ambient vision or their own lit cone) is now a distinctly weaker sighting than a real, direct one, matching how it'd actually look:

- **The beam is fully visible, at real range and angle** — whoever spots it sees exactly what your light is illuminating, at full brightness, the same distance and cone your flashlight actually reaches. A flashlight beam cutting through the dark is genuinely obvious from far away in real life, so this doesn't hold back.
- **The person is only a small, dim glimpse** — a limited, half-opacity peek right at the light source, not a crisp sprite. No nameplate either, since you can't read someone's name off a distant light.
- **A real, direct sighting is unaffected** — ambient vision or your own lit cone landing on someone still shows them fully: sprite, weapon, HP-based damage, and nameplate, exactly as before.

This is symmetric — it's just "is the *only* reason I can see this player their own glow," so it applies the same way whether a Hider is spotting the Seeker's light or vice versa. Server-side, this required splitting the old single canSee() boolean into a classifier that also reports *why* someone is visible, and passing a `glowOnly` flag down to the client for each player in the state broadcast, so rendering can tell the two cases apart.

## Voice chat

Not wired up yet, per the brief — text chat only for now. The chat/socket plumbing (one Socket.IO room) is structured so WebRTC signaling could be added later without restructuring anything.

## Project layout

```
src/
  server/
    types.ts   Shared interfaces: Player, StateBroadcast, EffectPayload, etc.
    map.ts     Map geometry: walls, collision, line-of-sight/vision helpers
    stats.ts   JSON-file backed player stats
    game.ts    Authoritative game state machine (lobby → countdown → phase1 → phase2 → ended)
    index.ts   Express + Socket.IO server, wires sockets to the game room
  public/
    types.d.ts Ambient client-side types (no import/export — see the file header for why)
    sprites.ts Procedurally-drawn pixel-art character/corpse/blood-splat sprites
    sound.ts   Web Audio synthesis: gunshot, hit grunt, melee swing, mute toggle
    client.ts  Canvas rendering (fog-of-war, sprites, gore), input, socket wiring
    index.html Lobby + in-game UI (not compiled — copied as-is by the build)
    style.css  Dark theme (not compiled — copied as-is by the build)
dist/            Build output (gitignored in spirit; regenerated by `npm run build`)
tsconfig.server.json   Compiles src/server -> dist/server (CommonJS, Node target)
tsconfig.client.json    Compiles src/public -> dist/public (module: "none", so client
                        files stay plain global <script>s, no bundler needed)
scripts/copy-static.js  Copies index.html/style.css into dist/public after tsc runs
data/
  stats.json   Persisted player stats (created automatically)
render.yaml      Render Blueprint spec — build/start commands, plan, env vars (see "Deploying" above)
.node-version    Pins the Node version Render (and other hosts that check this file) builds with
railway.toml     Tells Railway how to build/start this, if you use it instead of Render
Procfile         `web: npm start` — a fallback for any buildpack-style host that reads it
.gitignore       Keeps node_modules/, dist/, and data/ out of version control
```

### Why TypeScript is set up this way

The server compiles as normal CommonJS modules (`import`/`export`, real Node module resolution). The client is different on purpose: `sprites.ts`, `sound.ts`, and `client.ts` compile with `module: "none"`, meaning they stay plain global scripts loaded via `<script>` tags in the same order as before (`sprites.js`, then `sound.js`, then `client.js`) — no bundler, no `<script type="module">`, no import-path headaches in the browser. Shared type info for the client lives in `types.d.ts` as *ambient* (no `export` keyword) declarations, which TypeScript makes visible to every file in the same program automatically. Both sides independently redeclare the same handful of shapes (`WallRect`, `PlayerView`, etc.) by hand rather than sharing one module across two differently-configured `tsconfig`s — a small amount of duplication that avoids real build fragility.

## Ideas for further development

Roughly in order of "cheapest to add, biggest fun payoff first":

- ~~Mobile/touch controls~~ — done: twin joysticks + fire/flashlight/chat buttons, shown automatically on touch devices, with a compact layout for short landscape screens and a fix for iOS Safari's viewport-on-rotate quirks (`window.visualViewport` + `dvh`/`dvw` CSS units instead of trusting `innerWidth`/`innerHeight`/`%` alone).
- ~~Flashlight on/off~~ — done: toggle with F (or the HUD button/mobile button); a light that's on is visible to everyone nearby, not just whoever's aiming at it.
- ~~Themed map~~ — done: an abandoned-office reskin (desks, cubicles, a server room, dumpster/pallet/car-husk yard clutter) over the existing fixed layout — see "The map: an abandoned office" above. A logical next step in the same vein: cracked-window decals and faded room signage (BREAK ROOM, SERVER, etc.) for even more flavor, plus an actual room-by-room layout redesign (moving walls/doors, not just reskinning them) if the fixed layout ever feels stale.
- **Minimap** in a HUD corner showing the Seeker's rough last-known area (a "warm/cold" ping) to give Hiders actionable information without breaking the fog-of-war.
- ~~Gunshot distance falloff~~ — done: gunshots are audible well past sight range, with volume/pan scaled by distance (see "Hearing vs. seeing a gunshot" above). A muffled low-pass effect through walls would be a nice further touch — right now sound isn't wall-blocked at all, by design.
- **Footstep and hit-grunt distance falloff** — the gunshot hearing model above could extend to other sounds (footsteps in particular would give Hiders a genuinely new way to track the Seeker by ear).
- **Footstep sounds + a sprint/stamina meter** — "loud-but-fast vs quiet-but-slow" is a natural extension now that flashlight-off stealth exists, and it's cheap to reuse the `sound.ts` noise-burst technique for it.
- **Traps or noise-makers for Hiders** — a limited-use item (e.g., throw a can to distract the Seeker in that direction) — gives Hiders more agency than pure movement.
- **Private/named rooms** instead of one global lobby, so multiple groups can play simultaneously on the same server (biggest structural change, but straightforward given the `GameRoom` class is already self-contained — just instantiate more than one, keyed by room code).
- **Spectator camera controls** — right now eliminated players just watch passively; free camera movement or "follow a player" would make being eliminated less of a dead end.
- **Leaderboard endpoint/page** reading `data/stats.json` across all players, not just "my stats" — easy win since the data's already there.
- **Difficulty variants** — e.g., a "one Hider" tense 1v1 mode, or multiple Seekers for larger groups.
- **Replay/killcam** — store the last few seconds of position data server-side and replay it to the eliminated player, showing how they were found.

## Notes / known limits

This is a single-room prototype built for local/LAN play: everyone who connects joins the same lobby (no matchmaking or private rooms yet). If someone joins mid-match they're auto-added as a spectator until the next round.
