/**
 * Seeker client: canvas rendering (fog-of-war, sprites, gore), input capture,
 * and all socket.io wiring. This file, sprites.ts, and sound.ts are compiled
 * as plain global scripts (see tsconfig.client.json: `module: "none"`) and
 * loaded in order via <script> tags in index.html — same model as the
 * original JS version, just type-checked now.
 */

// ---------- local rendering-state types (not part of the server contract) ----------

interface Particle {
  kind: 'spark' | 'swing' | 'tracer';
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  color?: string;
  size?: number;
  ttl: number;
  maxTtl: number;
  angle?: number;
  ex?: number;
  ey?: number;
}

interface BloodStain {
  x: number;
  y: number;
  seed: number;
  rot: number;
  scale: number;
}

interface Corpse {
  x: number;
  y: number;
  role: 'seeker' | 'hider';
  rot: number;
}

interface WalkState {
  lastX: number;
  lastY: number;
  frame: 0 | 1;
  timer: number;
  /** Direction the body is currently facing, in radians (atan2-style). This
   *  tracks *movement*, not aim — a player can walk one way while their
   *  weapon/flashlight (drawn separately, from aimAngle) points another,
   *  same as a real person can look around while walking in a straight line. */
  facingAngle: number;
}

(() => {
  const socket = io();

  // ---------- DOM refs ----------
  function byId<T extends HTMLElement>(id: string): T {
    const el = document.getElementById(id);
    if (!el) throw new Error(`missing element #${id}`);
    return el as T;
  }

  const nameGate = byId<HTMLDivElement>('name-gate');
  const nameForm = byId<HTMLFormElement>('name-form');
  const nameInput = byId<HTMLInputElement>('name-input');

  const lobbyView = byId<HTMLDivElement>('lobby-view');
  const lobbyHint = byId<HTMLParagraphElement>('lobby-hint');
  const lobbyList = byId<HTMLUListElement>('lobby-player-list');
  const readyBtn = byId<HTMLButtonElement>('ready-btn');
  const statsBody = byId<HTMLDivElement>('stats-body');
  const chatLogLobby = byId<HTMLDivElement>('chat-log-lobby');
  const chatFormLobby = byId<HTMLFormElement>('chat-form-lobby');
  const chatInputLobby = byId<HTMLInputElement>('chat-input-lobby');

  /** Returns a non-null 2D context, or throws — keeps `ctx`/`maskCtx` typed
   *  as plain `CanvasRenderingContext2D` everywhere below instead of
   *  `CanvasRenderingContext2D | null`, since TypeScript doesn't carry a
   *  null-check's narrowing into function declarations defined afterward. */
  function get2dContext(el: HTMLCanvasElement): CanvasRenderingContext2D {
    const c = el.getContext('2d');
    if (!c) throw new Error('2D canvas context unavailable');
    return c;
  }

  const gameView = byId<HTMLDivElement>('game-view');
  const canvas = byId<HTMLCanvasElement>('game-canvas');
  const ctx = get2dContext(canvas);

  const phaseLabel = byId<HTMLDivElement>('phase-label');
  const phaseTimer = byId<HTMLDivElement>('phase-timer');
  const hpBarWrap = byId<HTMLDivElement>('hp-bar-wrap');
  const hpFill = byId<HTMLDivElement>('hp-fill');
  const hpLabel = byId<HTMLDivElement>('hp-label');
  const ammoWrap = byId<HTMLDivElement>('ammo-wrap');
  const ammoDots = byId<HTMLDivElement>('ammo-dots');
  const reloadLabel = byId<HTMLDivElement>('reload-label');
  const damageFlash = byId<HTMLDivElement>('damage-flash');
  const roleBanner = byId<HTMLDivElement>('role-banner');
  const resultsBanner = byId<HTMLDivElement>('results-banner');
  const resultsTitle = byId<HTMLDivElement>('results-title');
  const resultsReason = byId<HTMLDivElement>('results-reason');
  const resultsCountdown = byId<HTMLDivElement>('results-countdown');
  const hiderListEl = byId<HTMLUListElement>('hider-list');
  const chatPanelGame = byId<HTMLDivElement>('chat-panel-game');
  const chatToggleBtn = byId<HTMLButtonElement>('chat-toggle-btn');
  const chatUnreadBadge = byId<HTMLSpanElement>('chat-unread-badge');
  const chatLogGame = byId<HTMLDivElement>('chat-log-game');
  const chatFormGame = byId<HTMLFormElement>('chat-form-game');
  const chatInputGame = byId<HTMLInputElement>('chat-input-game');
  const muteBtn = byId<HTMLButtonElement>('mute-btn');
  const flashlightBtn = byId<HTMLButtonElement>('flashlight-btn');
  const chatOpenBtn = byId<HTMLButtonElement>('chat-open-btn');
  const moveJoystick = byId<HTMLDivElement>('move-joystick');
  const moveKnob = moveJoystick.querySelector<HTMLDivElement>('.joystick-knob')!;
  const aimJoystick = byId<HTMLDivElement>('aim-joystick');
  const aimKnob = aimJoystick.querySelector<HTMLDivElement>('.joystick-knob')!;
  const fireBtn = byId<HTMLButtonElement>('fire-btn');

  // ---------- Local state ----------
  let myName = '';
  let myId: string | null = null;
  let latestState: StateBroadcast | null = null;
  let ready = false;
  let lastPhase: Phase | null = null;
  let lastWinnerShown: Winner | undefined;

  const maskCanvas = document.createElement('canvas');
  const maskCtx = get2dContext(maskCanvas);

  const particles: Particle[] = []; // transient effects: sparks, blood spray
  const bloodStains: BloodStain[] = []; // persistent gory floor decals
  const corpses: Corpse[] = []; // bodies left behind at elimination locations
  const walkState = new Map<string, WalkState>(); // playerId -> walk-cycle tracking

  const input: {
    up: boolean; down: boolean; left: boolean; right: boolean;
    aimAngle: number; moveX: number | null; moveY: number | null;
  } = { up: false, down: false, left: false, right: false, aimAngle: 0, moveX: null, moveY: null };
  let mouseScreenX = 0;
  let mouseScreenY = 0;
  let chatFocused = false;

  // Touch devices get on-screen joysticks + buttons instead of keyboard/mouse.
  const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  if (isTouchDevice) document.body.classList.add('touch-device');
  // On a touch device the mouse-based aim (screen-center-relative) doesn't
  // apply, so the aim joystick drives `input.aimAngle` directly instead —
  // this flag just tells the render loop not to overwrite it from the
  // (nonexistent) mouse position every frame.
  let aimDrivenByTouch = false;

  // iOS Safari's window.innerWidth/innerHeight are unreliable right around an
  // orientation change — its address/tab bar shows, hides, or resizes itself
  // as part of rotating, and innerWidth/innerHeight can briefly (or, in some
  // versions, persistently) report the pre-rotation viewport, leaving the
  // canvas sized for portrait while the device is actually in landscape (the
  // "squished" look). window.visualViewport tracks the actual visible
  // viewport and updates correctly through that whole process, so prefer it
  // whenever it's available.
  function currentViewportSize(): { w: number; h: number } {
    const vv = window.visualViewport;
    if (vv) return { w: Math.round(vv.width), h: Math.round(vv.height) };
    return { w: window.innerWidth, h: window.innerHeight };
  }

  function resizeCanvas(): void {
    const { w, h } = currentViewportSize();
    canvas.width = w;
    canvas.height = h;
    maskCanvas.width = w;
    maskCanvas.height = h;
  }
  window.addEventListener('resize', resizeCanvas);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', resizeCanvas);
  }
  // Belt-and-suspenders for iOS Safari: 'orientationchange' fires right as
  // the rotation starts, before the browser chrome has finished settling
  // into its new size, so re-measure a couple more times shortly after
  // instead of trusting only the first reading.
  window.addEventListener('orientationchange', () => {
    resizeCanvas();
    setTimeout(resizeCanvas, 60);
    setTimeout(resizeCanvas, 300);
  });
  resizeCanvas();

  // ---------- Sound (mute toggle) ----------
  function updateMuteButton(): void {
    muteBtn.textContent = Sound.isMuted() ? '\u{1F507} Muted' : '\u{1F50A} Sound';
  }
  updateMuteButton();
  muteBtn.addEventListener('click', () => {
    Sound.toggleMute();
    updateMuteButton();
  });

  // ---------- Flashlight toggle ----------
  function updateFlashlightButton(on: boolean): void {
    flashlightBtn.textContent = on ? '\u{1F526} ON' : '\u{1F526} OFF';
    flashlightBtn.classList.toggle('off', !on);
  }
  flashlightBtn.addEventListener('click', () => socket.emit('toggleFlashlight'));

  // ---------- Mobile chat button ----------
  chatOpenBtn.addEventListener('click', () => {
    setChatCollapsed(false);
    chatInputGame.focus();
  });

  // ---------- Touch joysticks ----------
  /** Shared drag-tracking for one joystick: remembers which finger owns it
   *  (so moving the other joystick or tapping FIRE with a second finger
   *  doesn't interfere) and reports a [-1, 1] vector plus its magnitude. */
  function setupJoystick(
    container: HTMLElement,
    knob: HTMLElement,
    onChange: (x: number, y: number) => void,
    onRelease: () => void,
  ): void {
    let touchId: number | null = null;
    let centerX = 0;
    let centerY = 0;
    const maxRadius = 44;

    function findTouch(list: TouchList): Touch | null {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === touchId) return list[i];
      }
      return null;
    }

    container.addEventListener('touchstart', (e: TouchEvent) => {
      if (touchId !== null) return;
      const t = e.changedTouches[0];
      touchId = t.identifier;
      const rect = container.getBoundingClientRect();
      centerX = rect.left + rect.width / 2;
      centerY = rect.top + rect.height / 2;
      e.preventDefault();
    }, { passive: false });

    container.addEventListener('touchmove', (e: TouchEvent) => {
      const t = findTouch(e.changedTouches);
      if (!t) return;
      let dx = t.clientX - centerX;
      let dy = t.clientY - centerY;
      const dist = Math.hypot(dx, dy);
      if (dist > maxRadius) {
        dx = (dx / dist) * maxRadius;
        dy = (dy / dist) * maxRadius;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      onChange(dx / maxRadius, dy / maxRadius);
      e.preventDefault();
    }, { passive: false });

    function release(e: TouchEvent): void {
      if (findTouch(e.changedTouches) === null && touchId !== null) {
        // Not our touch ending — ignore (another finger lifted elsewhere).
        return;
      }
      touchId = null;
      knob.style.transform = 'translate(0, 0)';
      onRelease();
    }
    container.addEventListener('touchend', release);
    container.addEventListener('touchcancel', release);
  }

  setupJoystick(moveJoystick, moveKnob, (x, y) => {
    input.moveX = x;
    input.moveY = y;
  }, () => {
    input.moveX = 0;
    input.moveY = 0;
  });

  setupJoystick(aimJoystick, aimKnob, (x, y) => {
    // Ignore tiny deflections near center so releasing the stick near its
    // resting position doesn't jitter the aim angle.
    if (Math.hypot(x, y) > 0.15) {
      aimDrivenByTouch = true;
      input.aimAngle = Math.atan2(y, x);
    }
  }, () => {
    // Releasing the aim stick keeps facing the last direction — matches how
    // looking around normally works, rather than snapping back to angle 0.
  });

  fireBtn.addEventListener('touchstart', (e: TouchEvent) => {
    e.preventDefault();
    socket.emit('attack');
  }, { passive: false });

  // ---------- Name gate ----------
  nameForm.addEventListener('submit', (e: Event) => {
    e.preventDefault();
    // This click is a genuine user gesture, so it's the right place to spin
    // up the AudioContext — browsers refuse to play audio before one.
    Sound.init();
    const val = nameInput.value.trim();
    if (!val) return;
    myName = val;
    socket.emit('join', { name: myName }, (res: JoinAck) => {
      if (!res || !res.ok) return;
      myId = res.id;
      renderStats(res.myStats);
      nameGate.classList.add('hidden');
      lobbyView.classList.remove('hidden');
    });
  });

  // ---------- Lobby ----------
  readyBtn.addEventListener('click', () => {
    ready = !ready;
    socket.emit('ready', ready);
    readyBtn.textContent = ready ? 'Cancel Ready' : 'Ready Up';
    readyBtn.style.background = ready ? '#57d68a' : '';
  });

  function renderLobby(state: StateBroadcast): void {
    if (!state.lobby) return;
    lobbyList.innerHTML = '';
    const total = state.lobby.length;
    const readyCount = state.lobby.filter((p) => p.ready).length;
    lobbyHint.textContent = total < 2
      ? 'Need at least 2 players. Waiting...'
      : `${readyCount}/${total} ready. Match auto-starts when everyone is ready.`;
    for (const p of state.lobby) {
      const li = document.createElement('li');
      if (p.id === myId) li.classList.add('me');
      const nameSpan = document.createElement('span');
      nameSpan.textContent = p.name + (p.id === myId ? ' (you)' : '');
      const tag = document.createElement('span');
      tag.className = p.ready ? 'ready-tag' : 'notready-tag';
      tag.textContent = p.ready ? 'READY' : 'not ready';
      li.appendChild(nameSpan);
      li.appendChild(tag);
      lobbyList.appendChild(li);
    }
  }

  function renderStats(s: PlayerStats | null | undefined): void {
    if (!s) return;
    statsBody.innerHTML = '';
    const rows: Array<[string, number]> = [
      ['Matches Played', s.matchesPlayed],
      ['Total Wins', s.wins],
      ['Played as Seeker', s.seeker.played],
      ['Won as Seeker', s.seeker.won],
      ['Played as Hider', s.hider.played],
      ['Won as Hider', s.hider.won],
    ];
    for (const [label, val] of rows) {
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.innerHTML = `<span>${label}</span><span>${val}</span>`;
      statsBody.appendChild(row);
    }
  }

  function refreshStats(): void {
    if (!myName) return;
    socket.emit('getStats', myName, renderStats);
  }

  // ---------- Chat ----------
  function appendChat(container: HTMLElement, msg: ChatMessage): void {
    const div = document.createElement('div');
    div.className = 'msg' + (msg.system ? ' system' : '');
    if (msg.system) {
      div.textContent = msg.text;
    } else {
      div.innerHTML = `<span class="who">${escapeHtml(msg.from)}:</span> ${escapeHtml(msg.text)}`;
    }
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
  }

  function escapeHtml(s: string): string {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  // ---------- Collapsible in-game chat ----------
  // Starts collapsed (see index.html) so it doesn't eat gameplay screen space
  // by default — just a small pill until you actually want to read/send chat.
  let chatCollapsed = true;
  let chatUnread = 0;

  function setChatCollapsed(collapsed: boolean): void {
    chatCollapsed = collapsed;
    chatPanelGame.classList.toggle('collapsed', collapsed);
    if (!collapsed) {
      chatUnread = 0;
      updateChatUnreadBadge();
      chatLogGame.scrollTop = chatLogGame.scrollHeight;
    }
  }

  function updateChatUnreadBadge(): void {
    chatUnreadBadge.textContent = String(chatUnread);
    chatUnreadBadge.classList.toggle('hidden', chatUnread === 0);
  }

  chatToggleBtn.addEventListener('click', () => setChatCollapsed(!chatCollapsed));

  socket.on('chat', (msg: ChatMessage) => {
    appendChat(chatLogLobby, msg);
    appendChat(chatLogGame, msg);
    // Collapsed and not the one who just sent it — count it as unread rather
    // than silently losing it off-screen.
    if (chatCollapsed && !gameView.classList.contains('hidden')) {
      chatUnread += 1;
      updateChatUnreadBadge();
    }
  });

  chatFormLobby.addEventListener('submit', (e: Event) => {
    e.preventDefault();
    const text = chatInputLobby.value.trim();
    if (!text) return;
    socket.emit('chat', text);
    chatInputLobby.value = '';
  });

  chatFormGame.addEventListener('submit', (e: Event) => {
    e.preventDefault();
    const text = chatInputGame.value.trim();
    if (text) socket.emit('chat', text);
    chatInputGame.value = '';
    chatInputGame.blur();
    setChatCollapsed(true);
  });
  chatInputGame.addEventListener('focus', () => { chatFocused = true; });
  chatInputGame.addEventListener('blur', () => { chatFocused = false; });

  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if (chatFocused) {
      if (e.key === 'Escape') {
        chatInputGame.blur();
        setChatCollapsed(true);
      }
      return;
    }
    if (e.key === 'Enter' && !gameView.classList.contains('hidden')) {
      e.preventDefault();
      setChatCollapsed(false);
      chatInputGame.focus();
      return;
    }
    switch (e.key.toLowerCase()) {
      case 'w': case 'arrowup': input.up = true; break;
      case 's': case 'arrowdown': input.down = true; break;
      case 'a': case 'arrowleft': input.left = true; break;
      case 'd': case 'arrowright': input.right = true; break;
      case 'f':
        // e.repeat is true while the key is held down (OS key-repeat) — only
        // toggle once per physical press, not once per repeat event.
        if (!e.repeat) socket.emit('toggleFlashlight');
        break;
    }
  });
  window.addEventListener('keyup', (e: KeyboardEvent) => {
    if (chatFocused) return;
    switch (e.key.toLowerCase()) {
      case 'w': case 'arrowup': input.up = false; break;
      case 's': case 'arrowdown': input.down = false; break;
      case 'a': case 'arrowleft': input.left = false; break;
      case 'd': case 'arrowright': input.right = false; break;
    }
  });

  canvas.addEventListener('mousemove', (e: MouseEvent) => {
    mouseScreenX = e.clientX;
    mouseScreenY = e.clientY;
  });
  canvas.addEventListener('mousedown', () => {
    if (chatFocused) return;
    socket.emit('attack');
  });

  // Send input to server at a steady rate.
  setInterval(() => {
    if (gameView.classList.contains('hidden')) return;
    socket.emit('input', input);
  }, 1000 / 30);

  // ---------- Server state ----------
  socket.on('state', (state: StateBroadcast) => {
    latestState = state;

    if (state.phase === 'lobby') {
      lobbyView.classList.remove('hidden');
      gameView.classList.add('hidden');
      renderLobby(state);
    } else {
      lobbyView.classList.add('hidden');
      gameView.classList.remove('hidden');
      updateGameHud(state);
    }

    if (state.phase !== lastPhase) {
      onPhaseChange(state.phase, state);
      lastPhase = state.phase;
    }
  });

  function onPhaseChange(next: Phase, state: StateBroadcast): void {
    if (next === 'phase1' && state.self && (state.self.role === 'seeker' || state.self.role === 'hider')) {
      showRoleBanner(state.self.role);
      bloodStains.length = 0;
      corpses.length = 0;
      walkState.clear();
    }
    if (next === 'ended') {
      showResults(state);
      refreshStats();
    }
    if (next === 'lobby') {
      resultsBanner.classList.add('hidden');
      ready = false;
      readyBtn.textContent = 'Ready Up';
      readyBtn.style.background = '';
      lastWinnerShown = undefined;
    }
  }

  function showRoleBanner(role: 'seeker' | 'hider'): void {
    roleBanner.classList.remove('hidden');
    roleBanner.style.animation = 'none';
    void roleBanner.offsetWidth; // restart animation
    roleBanner.style.animation = '';
    if (role === 'seeker') {
      roleBanner.textContent = 'YOU ARE THE SEEKER';
      roleBanner.style.color = '#ef4d4d';
    } else {
      roleBanner.textContent = 'YOU ARE A HIDER — STAY HIDDEN';
      roleBanner.style.color = '#57d68a';
    }
  }

  function showResults(state: StateBroadcast): void {
    if (lastWinnerShown === state.winner) return;
    lastWinnerShown = state.winner;
    resultsBanner.classList.remove('hidden');
    if (state.winner === 'seeker') {
      resultsTitle.textContent = 'SEEKER WINS';
      resultsTitle.style.color = '#ef4d4d';
    } else {
      resultsTitle.textContent = 'HIDERS WIN';
      resultsTitle.style.color = '#57d68a';
    }
  }

  function updateGameHud(state: StateBroadcast): void {
    if (state.phase === 'countdown') {
      phaseLabel.textContent = 'Get Ready';
      phaseTimer.textContent = Math.ceil((state.countdownRemainingMs || 0) / 1000) + 's';
    } else if (state.phase === 'phase1') {
      phaseLabel.textContent = 'Hiders have flashlights only';
      phaseTimer.textContent = formatMs(state.phaseRemainingMs);
    } else if (state.phase === 'phase2') {
      phaseLabel.textContent = 'Hiders are armed with revolvers!';
      phaseTimer.textContent = formatMs(state.phaseRemainingMs);
    } else if (state.phase === 'ended') {
      phaseLabel.textContent = 'Match Over';
      phaseTimer.textContent = '';
      resultsReason.textContent = '';
      resultsCountdown.textContent = `Returning to lobby in ${Math.ceil((state.resultsRemainingMs || 0) / 1000)}s`;
    }

    if (state.self && state.self.alive && (state.self.role === 'seeker' || state.self.role === 'hider')) {
      hpBarWrap.classList.remove('hidden');
      hpFill.style.width = Math.max(0, state.self.hp) + '%';
      hpLabel.textContent = state.self.role === 'seeker' ? 'SEEKER' : 'YOU';
      hpFill.style.background = state.self.role === 'seeker'
        ? 'linear-gradient(90deg, #d63b3b, #ef7d3b)'
        : 'linear-gradient(90deg, #2f6fa8, #3ba8d6)';
    } else {
      hpBarWrap.classList.add('hidden');
    }

    updateAmmoHud(state);

    if (state.self) updateFlashlightButton(state.self.flashlightOn);

    if (state.hiderList) {
      hiderListEl.innerHTML = '';
      for (const h of state.hiderList) {
        const li = document.createElement('li');
        if (!h.alive) li.classList.add('eliminated');
        if (state.self && h.name === state.self.name && state.self.role === 'hider') li.classList.add('self-entry');
        const dot = document.createElement('span');
        dot.className = 'dot';
        const label = document.createElement('span');
        label.textContent = h.name;
        li.appendChild(dot);
        li.appendChild(label);
        hiderListEl.appendChild(li);
      }
    }
  }

  /** Mirrors the server's GameRoom.hasGun(): the Seeker always has a gun;
   *  a Hider only picks one up once phase 2 starts. */
  function hasGun(role: Role, phase: Phase): boolean {
    return role === 'seeker' || (role === 'hider' && phase === 'phase2');
  }

  function updateAmmoHud(state: StateBroadcast): void {
    const self = state.self;
    if (!self || !self.alive || !hasGun(self.role, state.phase)) {
      ammoWrap.classList.add('hidden');
      return;
    }
    ammoWrap.classList.remove('hidden');
    ammoDots.innerHTML = '';
    for (let i = 0; i < 6; i++) {
      const dot = document.createElement('span');
      dot.className = i < self.ammo ? 'round' : 'round spent';
      ammoDots.appendChild(dot);
    }
    reloadLabel.classList.toggle('hidden', self.reloadRemainingMs == null);
  }

  function formatMs(ms: number | null): string {
    if (ms == null) return '--:--';
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  // ---------- Effects (visual + audio) ----------
  let damageFlashTimeout: ReturnType<typeof setTimeout> | null = null;
  function triggerDamageFlash(strong: boolean): void {
    damageFlash.classList.add('hit');
    if (damageFlashTimeout) clearTimeout(damageFlashTimeout);
    damageFlashTimeout = setTimeout(() => damageFlash.classList.remove('hit'), strong ? 320 : 160);
  }

  function addBloodStain(x: number, y: number, scale: number): void {
    bloodStains.push({ x, y, seed: Math.random() * 10000, rot: Math.random() * Math.PI * 2, scale });
    if (bloodStains.length > 90) bloodStains.shift();
  }

  socket.on('effect', (fx: EffectPayload) => {
    const isMe = !!(latestState && latestState.self && fx.id === latestState.self.id);

    if (fx.type === 'kill') {
      // lethal hit: big gore burst, a lasting pool, and a body left on the ground
      addBloodStain(fx.x, fx.y, 1.5 + Math.random() * 0.6);
      spawnParticles(fx.x, fx.y, '#c21f2b', 42, 3.6);
      if (fx.role) corpses.push({ x: fx.x, y: fx.y, role: fx.role, rot: (Math.random() - 0.5) * 0.8 });
      if (corpses.length > 30) corpses.shift();
      Sound.playHitGrunt(true);
      if (isMe) triggerDamageFlash(true);
    } else if (fx.type === 'hit') {
      // non-lethal: smaller spray + smaller stain, scaled a bit by how hurt they now are
      const hurt = 1 - (fx.hp ?? 100) / 100;
      addBloodStain(fx.x, fx.y, 0.6 + hurt * 0.6);
      spawnParticles(fx.x, fx.y, '#c21f2b', 14 + Math.floor(hurt * 16), 2.3);
      Sound.playHitGrunt(false);
      if (isMe) triggerDamageFlash(false);
    } else if (fx.type === 'gunshot') {
      // heardOnly: this recipient is outside their own sight/flashlight range —
      // they get the bang (distance/pan-scaled) but no tracer/spark, since
      // that would show the shot right through a wall.
      if (!fx.heardOnly) {
        particles.push({ kind: 'tracer', x: fx.x, y: fx.y, ex: fx.endX, ey: fx.endY, ttl: 120, maxTtl: 120 });
        spawnParticles(fx.x, fx.y, '#ffe08a', 8, 2.5);
      }
      const self = latestState && latestState.self;
      const { volume, pan } = self ? gunshotAudioParams(fx.x, fx.y, self.x, self.y) : { volume: 1, pan: 0 };
      Sound.playGunshot(volume, pan);
    } else if (fx.type === 'flashlight-swing') {
      particles.push({ kind: 'swing', x: fx.x, y: fx.y, angle: fx.angle, color: '#f0d060', ttl: 160, maxTtl: 160 });
      Sound.playMeleeSwing(false);
    } else if (fx.type === 'reload') {
      // Self-only cue (the server only emits this to the reloading player),
      // so no need to gate on `isMe` here.
      Sound.playReload();
    } else if (fx.type === 'empty-click') {
      Sound.playEmptyClick();
    }
  });

  // Mirrors the server's GUNSHOT_HEARING_RANGE (src/server/game.ts) — how far
  // a gunshot's *sound* reaches, independent of how far you can *see* it.
  const GUNSHOT_HEARING_RANGE = 2000;
  // Distance at which stereo pan reaches full left/right. Smaller than the
  // hearing range on purpose — panning fully by "the far edge of earshot"
  // would make everything sound dead-center until it's almost inaudible.
  const GUNSHOT_PAN_DISTANCE = 500;

  /** Volume fades smoothly from 1 (right on top of the shooter) to ~0 at the
   *  edge of earshot, plus a left/right pan based on shooter position — this
   *  is what makes a distant gunshot a faint, directional crack instead of
   *  either full-volume or silent. */
  function gunshotAudioParams(shotX: number, shotY: number, listenerX: number, listenerY: number): { volume: number; pan: number } {
    const dx = shotX - listenerX;
    const dy = shotY - listenerY;
    const dist = Math.hypot(dx, dy);
    const linear = Math.max(0, 1 - dist / GUNSHOT_HEARING_RANGE);
    // Square-root curve: falls off faster up close, tails off more gently at
    // range, so a shot several hundred px away still reads as a real "crack"
    // instead of already having faded to a whisper.
    const volume = Math.pow(linear, 0.5);
    const pan = Math.max(-1, Math.min(1, dx / GUNSHOT_PAN_DISTANCE));
    return { volume, pan };
  }

  function spawnParticles(x: number, y: number, color: string, count: number, speed: number): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (0.3 + Math.random() * 0.7) * speed * 60;
      const isChunk = Math.random() < 0.15;
      particles.push({
        kind: 'spark', x, y, color,
        vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        size: isChunk ? 3 + Math.random() * 2.5 : undefined,
        ttl: 500 + Math.random() * 500, maxTtl: 1000,
      });
    }
  }

  // ---------- Render loop ----------
  let lastFrame = performance.now();
  function frame(now: number): void {
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    if (!gameView.classList.contains('hidden')) {
      render(dt);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  function render(dt: number): void {
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    if (!latestState || !latestState.self) return;
    const self = latestState.self;

    // Aim angle from mouse relative to screen center (where self is drawn).
    // On a touch device the aim joystick drives input.aimAngle directly
    // (see setupJoystick above), so leave it alone here.
    if (!aimDrivenByTouch) {
      input.aimAngle = Math.atan2(mouseScreenY - h / 2, mouseScreenX - w / 2);
    }

    const camX = self.x - w / 2;
    const camY = self.y - h / 2;

    ctx.save();
    ctx.translate(-camX, -camY);

    drawFloor();
    drawBloodStains();
    drawCorpses();
    drawWalls();
    drawPlayers(latestState.players, self);
    drawWorldParticles(dt);

    ctx.restore();

    drawTracers(camX, camY);
    applyDarkness(self, camX, camY);
    updateParticleLifetimes(dt);
  }

  // Mirrors the server's BUILDING shell in map.ts (fixed, hand-authored
  // layout, not sent over the wire) — used purely to give the client a
  // yard-vs-interior floor distinction without adding a wire-protocol field
  // for something that never changes.
  const BUILDING_BOUNDS = { x: 700, y: 350, w: 1000, h: 900 };

  interface DebrisBit { x: number; y: number; kind: 'paper' | 'crack' | 'stain'; rot: number; scale: number; }

  /** A fixed scatter of floor grime/debris across the whole map — purely
   *  decorative (drawn under the walls, which paint over any that land
   *  underneath one), computed once with a small seeded generator so it's
   *  the same every load instead of shifting around each render. */
  const floorDebris: DebrisBit[] = (() => {
    const items: DebrisBit[] = [];
    let seed = 918273;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const kinds: DebrisBit['kind'][] = ['paper', 'crack', 'stain'];
    for (let i = 0; i < 55; i++) {
      items.push({
        x: rnd() * 2400,
        y: rnd() * 1600,
        kind: kinds[Math.floor(rnd() * kinds.length)],
        rot: rnd() * Math.PI * 2,
        scale: 0.6 + rnd() * 0.8,
      });
    }
    return items;
  })();

  function drawFloorDebris(): void {
    for (const d of floorDebris) {
      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.rot);
      if (d.kind === 'paper') {
        ctx.fillStyle = 'rgba(210,205,190,0.10)';
        ctx.fillRect(-6 * d.scale, -8 * d.scale, 12 * d.scale, 16 * d.scale);
      } else if (d.kind === 'crack') {
        ctx.strokeStyle = 'rgba(0,0,0,0.25)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-10 * d.scale, 0);
        ctx.lineTo(10 * d.scale, 3 * d.scale);
        ctx.stroke();
      } else {
        ctx.fillStyle = 'rgba(40,35,25,0.12)';
        ctx.beginPath();
        ctx.ellipse(0, 0, 14 * d.scale, 8 * d.scale, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawFloor(): void {
    if (!latestState) return;
    const mapW = latestState.mapSize.w;
    const mapH = latestState.mapSize.h;

    // Yard: bare, cracked lot surrounding the building.
    ctx.fillStyle = '#100e13';
    ctx.fillRect(0, 0, mapW, mapH);
    ctx.strokeStyle = 'rgba(255,255,255,0.02)';
    ctx.lineWidth = 1;
    const gridStep = 100;
    ctx.beginPath();
    for (let x = 0; x <= mapW; x += gridStep) { ctx.moveTo(x, 0); ctx.lineTo(x, mapH); }
    for (let y = 0; y <= mapH; y += gridStep) { ctx.moveTo(0, y); ctx.lineTo(mapW, y); }
    ctx.stroke();

    // Building interior: worn office tile, a distinct tone + finer grid so
    // stepping indoors actually reads as a different kind of space.
    const b = BUILDING_BOUNDS;
    ctx.fillStyle = '#18141b';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    const tile = 80;
    ctx.beginPath();
    for (let x = b.x; x <= b.x + b.w; x += tile) { ctx.moveTo(x, b.y); ctx.lineTo(x, b.y + b.h); }
    for (let y = b.y; y <= b.y + b.h; y += tile) { ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); }
    ctx.stroke();

    drawFloorDebris();
  }

  /** Small deterministic per-wall pseudo-random generator (position-seeded,
   *  not Math.random) so a given wall's texture jitter — crack placement,
   *  stain position, etc — looks the same every frame instead of flickering. */
  function propRandom(wl: WallRect): (salt: number) => number {
    const base = wl.x * 928371 + wl.y * 123457;
    return (salt: number): number => {
      const v = Math.sin(base + salt * 12.9898) * 43758.5453;
      return v - Math.floor(v);
    };
  }

  /** Crumbling exterior concrete — the facility's outer shell. */
  function drawBoundaryWall(wl: WallRect): void {
    ctx.fillStyle = '#2b2723';
    ctx.fillRect(wl.x, wl.y, wl.w, wl.h);
    ctx.strokeStyle = '#463f36';
    ctx.lineWidth = 2;
    ctx.strokeRect(wl.x + 1, wl.y + 1, wl.w - 2, wl.h - 2);

    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 1;
    const seam = 60;
    ctx.beginPath();
    if (wl.w >= wl.h) {
      for (let x = wl.x + seam; x < wl.x + wl.w; x += seam) { ctx.moveTo(x, wl.y); ctx.lineTo(x, wl.y + wl.h); }
    } else {
      for (let y = wl.y + seam; y < wl.y + wl.h; y += seam) { ctx.moveTo(wl.x, y); ctx.lineTo(wl.x + wl.w, y); }
    }
    ctx.stroke();

    // A couple of deterministic rust/crack streaks for the abandoned look.
    const rnd = propRandom(wl);
    const streaks = 2 + Math.floor(rnd(0) * 2);
    for (let i = 0; i < streaks; i++) {
      const sx = wl.x + rnd(i * 3 + 1) * wl.w;
      const sy = wl.y + rnd(i * 3 + 2) * wl.h;
      ctx.strokeStyle = 'rgba(130,95,50,0.22)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + (rnd(i * 3 + 3) - 0.5) * 20, sy + (wl.h >= wl.w ? 24 : 6));
      ctx.stroke();
    }
  }

  /** Damaged interior drywall/partition — water stains + peeling paint. */
  function drawInteriorWall(wl: WallRect): void {
    ctx.fillStyle = '#332f3a';
    ctx.fillRect(wl.x, wl.y, wl.w, wl.h);
    ctx.strokeStyle = '#4a4456';
    ctx.lineWidth = 2;
    ctx.strokeRect(wl.x + 1, wl.y + 1, wl.w - 2, wl.h - 2);

    const rnd = propRandom(wl);
    if (rnd(10) > 0.4) {
      const bx = wl.x + rnd(11) * wl.w;
      const by = wl.y + rnd(12) * wl.h;
      const r = 8 + rnd(13) * 10;
      const grad = ctx.createRadialGradient(bx, by, 0, bx, by, r);
      grad.addColorStop(0, 'rgba(70,60,40,0.32)');
      grad.addColorStop(1, 'rgba(70,60,40,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (rnd(20) > 0.5) {
      const px = wl.x + rnd(21) * Math.max(1, wl.w - 12);
      const py = wl.y + rnd(22) * Math.max(1, wl.h - 8);
      ctx.fillStyle = 'rgba(200,195,180,0.12)';
      ctx.fillRect(px, py, 10, 6);
    }
  }

  /** A specific office/yard prop for 'furniture'/'yard' obstacles — same
   *  collision footprint as a plain wall, just drawn as something you'd
   *  actually find in an abandoned office or the lot outside it. */
  function drawProp(wl: WallRect): void {
    const { x, y, w, h } = wl;
    const rnd = propRandom(wl);

    // Soft contact shadow ties every prop down to the floor under it.
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h + 3, w / 2, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    switch (wl.variant) {
      case 'desk': {
        ctx.fillStyle = '#6b4a2f';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#54381f';
        ctx.fillRect(x, y, w, 6);
        ctx.fillStyle = '#1a1a1a';
        ctx.fillRect(x + w * 0.55, y + h * 0.15, w * 0.35, h * 0.4);
        ctx.fillStyle = 'rgba(120,200,220,0.35)';
        ctx.fillRect(x + w * 0.58, y + h * 0.19, w * 0.29, h * 0.28);
        ctx.fillStyle = '#2a2a2a';
        ctx.fillRect(x + w * 0.12, y + h * 0.65, w * 0.35, h * 0.15);
        break;
      }
      case 'filing-cabinet': {
        ctx.fillStyle = '#4a4e55';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#2e3236';
        ctx.lineWidth = 1;
        for (let i = 1; i < 3; i++) {
          const dy = y + (h / 3) * i;
          ctx.beginPath(); ctx.moveTo(x, dy); ctx.lineTo(x + w, dy); ctx.stroke();
        }
        ctx.fillStyle = '#8a8e94';
        for (let i = 0; i < 3; i++) {
          ctx.fillRect(x + w / 2 - 8, y + (h / 3) * i + h / 6 - 2, 16, 4);
        }
        break;
      }
      case 'break-table': {
        ctx.fillStyle = '#7a5a38';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#5e4327';
        ctx.fillRect(x, y, w, 5);
        ctx.strokeStyle = 'rgba(40,25,10,0.4)';
        ctx.lineWidth = 2;
        [0.3, 0.7].forEach((f, i) => {
          ctx.beginPath();
          ctx.arc(x + w * f, y + h * (0.4 + i * 0.2), 6, 0, Math.PI * 2);
          ctx.stroke();
        });
        break;
      }
      case 'cubicle': {
        ctx.fillStyle = '#565a72';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#3d3f52';
        ctx.lineWidth = 1;
        for (let i = -h; i < w; i += 8) {
          ctx.beginPath(); ctx.moveTo(x + i, y); ctx.lineTo(x + i + h, y + h); ctx.stroke();
        }
        ctx.strokeStyle = '#6f7490';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
        break;
      }
      case 'server-rack': {
        ctx.fillStyle = '#1c1c20';
        ctx.fillRect(x, y, w, h);
        for (let dy = y + 6; dy < y + h - 4; dy += 10) {
          ctx.fillStyle = rnd(dy) > 0.5 ? '#3fae55' : '#c98a2c';
          ctx.fillRect(x + 4, dy, 4, 4);
          ctx.fillStyle = '#333';
          ctx.fillRect(x + 12, dy, Math.max(0, w - 18), 4);
        }
        break;
      }
      case 'dumpster': {
        ctx.fillStyle = '#3a4a34';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#2c3a28';
        ctx.fillRect(x, y, w, h * 0.25);
        ctx.strokeStyle = 'rgba(120,60,20,0.3)';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x + w * 0.2, y); ctx.lineTo(x + w * 0.1, y + h); ctx.stroke();
        break;
      }
      case 'pallet-stack': {
        ctx.fillStyle = '#7a5c36';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#553d1f';
        ctx.lineWidth = 2;
        for (let dy = y + 8; dy < y + h; dy += 12) {
          ctx.beginPath(); ctx.moveTo(x, dy); ctx.lineTo(x + w, dy); ctx.stroke();
        }
        break;
      }
      case 'car-husk': {
        ctx.fillStyle = '#5a3a35';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = 'rgba(160,190,200,0.25)';
        ctx.fillRect(x + w * 0.15, y + h * 0.15, w * 0.7, h * 0.3);
        ctx.fillStyle = '#1c1414';
        ctx.fillRect(x + w * 0.05, y + h * 0.7, w * 0.15, h * 0.25);
        ctx.fillRect(x + w * 0.8, y + h * 0.7, w * 0.15, h * 0.25);
        break;
      }
      case 'planter': {
        ctx.fillStyle = '#5c5850';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#403c36';
        ctx.fillRect(x, y, w, 6);
        ctx.strokeStyle = '#3a2f22';
        ctx.lineWidth = 2;
        const stalks = 3 + Math.floor(rnd(1) * 3);
        for (let i = 0; i < stalks; i++) {
          const sx = x + (w / (stalks + 1)) * (i + 1);
          ctx.beginPath();
          ctx.moveTo(sx, y);
          ctx.lineTo(sx + (rnd(i + 2) - 0.5) * 10, y - 10 - rnd(i + 3) * 12);
          ctx.stroke();
        }
        break;
      }
      case 'crate-stack': {
        ctx.fillStyle = '#8a6a3e';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#5e451f';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
        ctx.beginPath();
        ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y + h);
        ctx.moveTo(x, y + h / 2); ctx.lineTo(x + w, y + h / 2);
        ctx.stroke();
        break;
      }
      case 'barrel': {
        ctx.fillStyle = '#6e4020';
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#402210';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, Math.max(0, w / 2 - 3), Math.max(0, h / 2 - 3), 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
      case 'fence-section': {
        ctx.strokeStyle = 'rgba(150,150,160,0.4)';
        ctx.lineWidth = 1.5;
        const step = 14;
        ctx.beginPath();
        for (let i = -h; i < w; i += step) { ctx.moveTo(x + i, y + h); ctx.lineTo(x + i + h, y); }
        for (let i = 0; i < w + h; i += step) { ctx.moveTo(x + i, y); ctx.lineTo(x + i - h, y + h); }
        ctx.stroke();
        ctx.strokeStyle = 'rgba(150,150,160,0.55)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);
        break;
      }
      default: {
        ctx.fillStyle = '#403a4a';
        ctx.fillRect(x, y, w, h);
      }
    }
  }

  function drawWalls(): void {
    if (!latestState) return;
    for (const wl of latestState.walls) {
      if (wl.kind === 'boundary') drawBoundaryWall(wl);
      else if (wl.kind === 'furniture' || wl.kind === 'yard') drawProp(wl);
      else drawInteriorWall(wl);
    }
  }

  function drawBloodStains(): void {
    for (const b of bloodStains) {
      const sprite = Sprites.getBloodSplat(b.seed);
      const size = 40 * (b.scale || 1);
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot || 0);
      ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }

  function drawCorpses(): void {
    for (const c of corpses) {
      const sprite = Sprites.getCorpse(c.role);
      const dispW = sprite.width * 1.9;
      const dispH = sprite.height * 1.9;
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(sprite, -dispW / 2, -dispH / 2, dispW, dispH);
      ctx.restore();
    }
  }

  function hpToStage(hp: number | null | undefined): number {
    if (hp == null) return 0;
    if (hp >= 75) return 0;
    if (hp >= 50) return 1;
    if (hp >= 25) return 2;
    return 3;
  }

  /** Reads whatever movement intent is currently pressed locally (WASD or
   *  the touch joystick) as a direction vector. Used only for the local
   *  player's own facing, so it updates instantly instead of waiting a
   *  network round-trip like remote players' facing has to. */
  function localMoveVector(): { x: number; y: number } | null {
    if (input.moveX != null && input.moveY != null && (input.moveX !== 0 || input.moveY !== 0)) {
      return { x: input.moveX, y: input.moveY };
    }
    let x = 0;
    let y = 0;
    if (input.up) y -= 1;
    if (input.down) y += 1;
    if (input.left) x -= 1;
    if (input.right) x += 1;
    return (x !== 0 || y !== 0) ? { x, y } : null;
  }

  /** Updates (and returns) a player's walk-cycle frame and body-facing angle
   *  for this render frame. Facing tracks movement, not aim — the local
   *  player's facing comes straight from their current input for zero
   *  latency; everyone else's comes from how their position just changed,
   *  since that's all the network gives us for them. Either way, once
   *  movement stops the last facing direction is kept (people don't spin
   *  around to face the camera the instant they stop walking). */
  function updateWalkState(p: PlayerView, isSelf: boolean): WalkState {
    let ws = walkState.get(p.id);
    if (!ws) {
      ws = { lastX: p.x, lastY: p.y, frame: 0, timer: 0, facingAngle: Math.PI / 2 };
      walkState.set(p.id, ws);
    }
    const moved = Math.hypot(p.x - ws.lastX, p.y - ws.lastY);

    if (isSelf) {
      const v = localMoveVector();
      if (v) ws.facingAngle = Math.atan2(v.y, v.x);
    } else if (moved > 0.6) {
      ws.facingAngle = Math.atan2(p.y - ws.lastY, p.x - ws.lastX);
    }

    ws.lastX = p.x;
    ws.lastY = p.y;
    if (moved > 0.6) {
      ws.timer += 1;
      if (ws.timer > 4) {
        ws.frame = ws.frame === 0 ? 1 : 0;
        ws.timer = 0;
      }
    } else {
      ws.frame = 0;
      ws.timer = 0;
    }
    return ws;
  }

  /** Buckets a facing angle into one of the three sprite directions we
   *  actually draw (down/up/side), plus whether to mirror the side view for
   *  "facing left" — same left/right flip trick the old aim-based version
   *  used, just driven by movement direction now instead of aim. */
  function classifyFacing(angle: number): { facing: 'down' | 'up' | 'side'; flipLeft: boolean } {
    const deg = (angle * 180) / Math.PI; // atan2 range: -180..180
    if (deg > 45 && deg < 135) return { facing: 'down', flipLeft: false };
    if (deg < -45 && deg > -135) return { facing: 'up', flipLeft: false };
    return { facing: 'side', flipLeft: Math.abs(deg) > 90 };
  }

  function drawWeapon(p: PlayerView, isSeeker: boolean): void {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.aimAngle);
    if (isSeeker) {
      ctx.fillStyle = '#161616';
      ctx.fillRect(6, -2, 17, 4);
      ctx.fillStyle = '#3a3a3a';
      ctx.fillRect(21, -2.5, 4, 5);
    } else if (latestState && latestState.phase === 'phase2') {
      // A Hider's revolver, once phase 2 starts — same basic silhouette as
      // the Seeker's gun (so it reads as "a gun" at a glance) but a visibly
      // different weapon: a round cylinder bump behind the barrel and a
      // warmer, worn-brass grip color instead of flat gunmetal gray.
      ctx.fillStyle = '#2a2620';
      ctx.fillRect(6, -1.8, 13, 3.6);
      ctx.fillStyle = '#4a3a26';
      ctx.beginPath();
      ctx.arc(6, 0, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#8a6a3a';
      ctx.fillRect(2, -1.2, 4, 2.4);
    } else {
      ctx.fillStyle = '#3a3a3a';
      ctx.fillRect(6, -2.5, 11, 5);
      ctx.fillStyle = '#f0d060';
      ctx.beginPath();
      ctx.arc(18, 0, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** The actual gameplay flashlight range/half-angle, shared with the
   *  server's SEEKER_FLASHLIGHT_RANGE/HIDER_FLASHLIGHT_RANGE constants
   *  (kept as separate client-side literals per the project's existing
   *  client/server type-duplication convention — see types.d.ts header). */
  function flashlightRange(role: 'seeker' | 'hider'): number {
    return role === 'seeker' ? 480 : 270;
  }
  function flashlightHalfAngle(role: 'seeker' | 'hider'): number {
    return ((role === 'seeker' ? 26 : 20) * Math.PI) / 180;
  }

  /** How much of a glow-only-visible player you get to glimpse — deliberately
   *  small, just enough to make out a vague shape near their light, not a
   *  full clear sighting. Paired with a *separate*, much larger wedge-shaped
   *  fog reveal for their actual beam (see applyDarkness) — in real life you'd
   *  clearly see a flashlight beam sweeping through the dark from far away,
   *  even though you can't make out the person holding it. */
  function glowGlimpseRadius(): number {
    return 30;
  }

  /** A visible light source is noticeable from a distance in real life —
   *  draw a bright, full-strength beam/cone for any *other* visible player
   *  whose flashlight is on, at the same range/angle as the real gameplay
   *  cone, so spotting someone's light reads as "there's a real flashlight
   *  beam over there," not a faint smudge. Your own flashlight is instead
   *  represented by the fog-of-war cone itself (see applyDarkness), so this
   *  skips `self`. Drawn in world space, before the fog overlay — for a
   *  glow-only sighting, applyDarkness carves a matching wedge-shaped hole
   *  so this beam actually shows through the dark; for a directly-visible
   *  target, whatever fog hole already reveals them covers this too. */
  function drawOtherFlashlightGlow(p: PlayerView): void {
    const range = flashlightRange(p.role as 'seeker' | 'hider');
    const halfAngle = flashlightHalfAngle(p.role as 'seeker' | 'hider');
    const color = p.role === 'seeker' ? 'rgba(255,214,130,0.55)' : 'rgba(240,208,96,0.5)';
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.aimAngle);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, range);
    grad.addColorStop(0, color);
    grad.addColorStop(0.7, color);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, range, -halfAngle, halfAngle);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawPlayers(players: PlayerView[], self: PlayerView): void {
    // Glow layer first so character sprites/nameplates draw crisply on top.
    for (const p of players) {
      if (!p.alive || p.id === self.id || !p.flashlightOn) continue;
      if (p.role !== 'seeker' && p.role !== 'hider') continue;
      drawOtherFlashlightGlow(p);
    }

    for (const p of players) {
      if (!p.alive || (p.role !== 'seeker' && p.role !== 'hider')) continue;
      const isMe = p.id === self.id;
      const isSeeker = p.role === 'seeker';
      // A glow-only sighting (their light is the *only* reason we can see
      // them — no real, direct line on them) gets a dim, partial render:
      // a glimpse of them near their light, not a full clear view. Matches
      // the small fog glimpse-hole applyDarkness punches for them.
      const dimmed = p.glowOnly && !isMe;
      const stage = hpToStage(p.hp);
      const ws = updateWalkState(p, isMe);
      const { facing, flipLeft } = classifyFacing(ws.facingAngle);
      const sprite = Sprites.getCharacter(p.role, ws.frame, stage, facing);
      const dispW = Sprites.NATIVE_W * 2.2;
      const dispH = Sprites.NATIVE_H * 2.2;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.imageSmoothingEnabled = false;
      ctx.scale(flipLeft ? -1 : 1, 1);
      if (dimmed) ctx.globalAlpha = 0.55;
      ctx.drawImage(sprite, -dispW / 2, -dispH / 2, dispW, dispH);
      if (isMe) {
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(-dispW / 2 + 1, -dispH / 2 + 1, dispW - 2, dispH - 2);
      }
      ctx.restore();

      ctx.save();
      if (dimmed) ctx.globalAlpha = 0.55;
      drawWeapon(p, isSeeker);
      ctx.restore();

      // Nameplate — skipped for a glow-only glimpse. You wouldn't read
      // someone's name off a vague light in the distance; you only get
      // that once you can actually, directly see them.
      if (!dimmed) {
        ctx.font = '12px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillText(p.name, p.x, p.y - dispH / 2 - 8);
      }
    }
  }

  function drawWorldParticles(dt: number): void {
    for (const pt of particles) {
      if (pt.kind === 'spark') {
        const life = pt.ttl / pt.maxTtl;
        ctx.globalAlpha = Math.max(0, life);
        ctx.fillStyle = pt.color || '#fff';
        if (pt.size) {
          const r = pt.size * life;
          ctx.save();
          ctx.translate(pt.x, pt.y);
          ctx.rotate((pt.x * 0.01 + pt.y * 0.01) % (Math.PI * 2));
          ctx.fillRect(-r / 2, -r / 2, r, r);
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3 * life + 1, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        pt.x += (pt.vx || 0) * dt;
        pt.y += (pt.vy || 0) * dt;
        pt.vx = (pt.vx || 0) * 0.9;
        pt.vy = (pt.vy || 0) * 0.9;
      } else if (pt.kind === 'swing') {
        const life = pt.ttl / pt.maxTtl;
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.angle || 0);
        ctx.strokeStyle = pt.color || '#fff';
        ctx.globalAlpha = Math.max(0, life);
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(0, 0, 60, -0.9, 0.9);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.restore();
      }
    }
  }

  function drawTracers(camX: number, camY: number): void {
    for (const pt of particles) {
      if (pt.kind !== 'tracer') continue;
      const life = pt.ttl / pt.maxTtl;
      ctx.globalAlpha = Math.max(0, life);
      ctx.strokeStyle = '#fff3c4';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pt.x - camX, pt.y - camY);
      ctx.lineTo((pt.ex ?? pt.x) - camX, (pt.ey ?? pt.y) - camY);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  function updateParticleLifetimes(dt: number): void {
    for (let i = particles.length - 1; i >= 0; i--) {
      particles[i].ttl -= dt * 1000;
      if (particles[i].ttl <= 0) particles.splice(i, 1);
    }
  }

  // ---------- Fog of war ----------
  function applyDarkness(self: PlayerView, camX: number, camY: number): void {
    // Spectators (and eliminated players, who become spectator-like) already
    // get an omniscient player list from the server — there's nothing being
    // hidden from them, so fogging their view would just be wrong.
    if (self.role === 'spectator' || !self.alive) return;

    const w = canvas.width;
    const h = canvas.height;
    const screenX = w / 2;
    const screenY = h / 2;
    const isSeeker = self.role === 'seeker';
    const ambient = isSeeker ? 90 : 140;
    const range = flashlightRange(self.role as 'seeker' | 'hider');
    const halfAngle = flashlightHalfAngle(self.role as 'seeker' | 'hider');
    const aim = input.aimAngle;

    maskCtx.globalCompositeOperation = 'source-over';
    maskCtx.fillStyle = '#000';
    maskCtx.fillRect(0, 0, w, h);

    maskCtx.globalCompositeOperation = 'destination-out';

    // ambient falloff
    const grad = maskCtx.createRadialGradient(screenX, screenY, 0, screenX, screenY, ambient);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    maskCtx.fillStyle = grad;
    maskCtx.beginPath();
    maskCtx.arc(screenX, screenY, ambient, 0, Math.PI * 2);
    maskCtx.fill();

    // Flashlight cone falloff — only when it's actually on. With it off you
    // get just the short ambient bubble above: a much darker view, but you
    // also won't be lighting yourself up for everyone else to spot (see
    // drawOtherFlashlightGlow / server canSee()).
    if (self.flashlightOn) {
      maskCtx.save();
      maskCtx.beginPath();
      maskCtx.moveTo(screenX, screenY);
      maskCtx.arc(screenX, screenY, range, aim - halfAngle, aim + halfAngle);
      maskCtx.closePath();
      maskCtx.clip();
      const grad2 = maskCtx.createRadialGradient(screenX, screenY, 0, screenX, screenY, range);
      grad2.addColorStop(0, 'rgba(0,0,0,1)');
      grad2.addColorStop(0.75, 'rgba(0,0,0,0.95)');
      grad2.addColorStop(1, 'rgba(0,0,0,0)');
      maskCtx.fillStyle = grad2;
      maskCtx.fillRect(screenX - range, screenY - range, range * 2, range * 2);
      maskCtx.restore();
    }

    // A glow-only-visible player (server: glowOnly true — the only reason we
    // can see them is their own flashlight) gets two separate holes, matching
    // how it actually looks in the dark: you clearly see the *beam* from far
    // away, but only get a small, dim glimpse of the person themselves.
    //
    //  1. A small, partially-dim hole right at their position (paired with
    //     the reduced-alpha sprite/weapon render in drawPlayers) — "only a
    //     portion of them is visible."
    //  2. A full-strength wedge hole at their actual flashlight range/angle,
    //     oriented the way they're facing — matches the bright beam graphic
    //     drawOtherFlashlightGlow() already drew in world space, letting it
    //     genuinely show through the dark instead of being blacked out
    //     everywhere the fog doesn't otherwise already reveal.
    //
    // Directly-visible players (glowOnly false) need nothing extra here —
    // whatever normal hole already reveals them (ambient bubble or your own
    // cone) covers their beam graphic too.
    if (latestState) {
      for (const p of latestState.players) {
        if (p.id === self.id || !p.alive || !p.flashlightOn || !p.glowOnly) continue;
        if (p.role !== 'seeker' && p.role !== 'hider') continue;
        const px = p.x - camX;
        const py = p.y - camY;

        // 1. Small, dim "portion of them" glimpse.
        const glimpse = glowGlimpseRadius();
        const gradGlimpse = maskCtx.createRadialGradient(px, py, 0, px, py, glimpse);
        gradGlimpse.addColorStop(0, 'rgba(0,0,0,0.6)');
        gradGlimpse.addColorStop(1, 'rgba(0,0,0,0)');
        maskCtx.fillStyle = gradGlimpse;
        maskCtx.beginPath();
        maskCtx.arc(px, py, glimpse, 0, Math.PI * 2);
        maskCtx.fill();

        // 2. Full-strength wedge matching their actual beam.
        const beamRange = flashlightRange(p.role);
        const beamHalfAngle = flashlightHalfAngle(p.role);
        maskCtx.save();
        maskCtx.beginPath();
        maskCtx.moveTo(px, py);
        maskCtx.arc(px, py, beamRange, p.aimAngle - beamHalfAngle, p.aimAngle + beamHalfAngle);
        maskCtx.closePath();
        maskCtx.clip();
        const gradBeam = maskCtx.createRadialGradient(px, py, 0, px, py, beamRange);
        gradBeam.addColorStop(0, 'rgba(0,0,0,1)');
        gradBeam.addColorStop(0.75, 'rgba(0,0,0,0.95)');
        gradBeam.addColorStop(1, 'rgba(0,0,0,0)');
        maskCtx.fillStyle = gradBeam;
        maskCtx.fillRect(px - beamRange, py - beamRange, beamRange * 2, beamRange * 2);
        maskCtx.restore();
      }
    }

    maskCtx.globalCompositeOperation = 'source-over';

    ctx.drawImage(maskCanvas, 0, 0);
  }
})();
