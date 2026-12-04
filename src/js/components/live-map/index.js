// Hero illustration: a live map of connections.
//
// Your app broadcasts through the AnyCable server (drawn with the real AnyCable
// logo) to a field of client devices; one dot stands for 100 connections.
// Three scenarios show what the delivery guarantees mean in practice: an
// unreliable network (missed messages wait in stream history and replay on
// reconnect), an app deploy (connections stay open) and a reconnect storm
// (every client reconnects at once; AnyCable restores sessions from its cache
// without calling the app). A switch replays the same events on an in-process WebSocket
// server, where messages are lost and the storm crashes the app until clients
// back off far enough for it to recover.
//
// The visitor can run a scenario with its button, or step through all six
// with the left and right arrow keys while the map is on screen: the three
// on AnyCable, then the same three in-process, switching the server where
// the two halves meet. Either way the running scenario ends and the new one
// starts.
//
// The traffic is simulated (sim.js) and drawn on a canvas (draw.js).
// Autoplay walks through all six steps in order, each starting a short pause
// after the previous one ends, so none is ever skipped. A visitor's own
// choice pauses it; once nothing has run for RESUME_AFTER_S it carries on
// from the step after the visitor's last one, so every visitor gets to see
// all six. Rendering pauses while the hero is off screen, and with reduced
// motion there is no autoplay.

import { readTheme } from './theme.js';
import { logoForLightPanel } from './logo.js';
import { computeLayout } from './layout.js';
import { createSim, PER, fmt } from './sim.js';
import { createRenderer } from './draw.js';

const SCENARIOS = ['tunnel', 'deploy', 'storm'];
const MODES = ['any', 'ws'];
// The arrow keys' order: every scenario on AnyCable, then in-process.
const STEPS = MODES.flatMap(mode => SCENARIOS.map(name => ({ mode, name })));
// Autoplay pauses: before the first step, between steps, and after the
// server switches, so the new map settles before its first scenario.
const FIRST_S = 2;
const GAP_S = 1.5;
const SWITCH_S = 2;
const RESUME_AFTER_S = 8;
const MAX_FRAME_S = 0.05;
const TALLY_EVERY_S = 0.2;

const root = document.querySelector("[data-controller='live-map']");
if (root) initLiveMap(root);

function initLiveMap(root) {
  const q = name => root.querySelector(`[data-live-map-target='${name}']`);
  const canvas = q('canvas');
  const ctx = canvas.getContext('2d');
  const reducedMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)'
  ).matches;
  function log(message, tone) {
    const line = document.createElement('p');
    line.className = 'live-map__log-line';
    if (tone) line.classList.add(`live-map__log-line_${tone}`);
    line.textContent = message;
    q('log').replaceChildren(line);
  }

  const sim = createSim({ log, reducedMotion });
  const renderer = createRenderer(ctx, sim, {
    theme: readTheme(root),
    logo: logoForLightPanel(),
    reducedMotion,
  });

  // live-map.scss sets --live-map-layout to "stacked" on narrow panels.
  function layout() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const stacked =
      getComputedStyle(canvas).getPropertyValue('--live-map-layout').trim() ===
      'stacked';
    sim.setLayout(computeLayout(width, height, stacked));
    renderer.resize(width, height);
  }

  // Index in SCENARIOS of the scenario started most recently on this server;
  // -1 before the first.
  let current = -1;
  function setMode(mode) {
    if (!sim.setMode(mode)) return;
    current = -1;
    q('mode-any').setAttribute('aria-pressed', String(mode === 'any'));
    q('mode-ws').setAttribute('aria-pressed', String(mode === 'ws'));
  }

  // Autoplay, until the visitor takes over
  let auto = !reducedMotion;
  let nextStep = 0; // index into STEPS
  let wait = FIRST_S;
  // The step the visitor saw last: -1 on a server means before its first.
  function stepIndex() {
    return MODES.indexOf(sim.mode) * SCENARIOS.length + current;
  }
  function play(dt) {
    if (sim.running) return;
    wait -= dt;
    if (wait > 0) return;
    const step = STEPS[nextStep];
    if (step.mode !== sim.mode) {
      setMode(step.mode);
      wait = SWITCH_S;
      return;
    }
    if (sim.start(step.name)) current = SCENARIOS.indexOf(step.name);
    nextStep = (nextStep + 1) % STEPS.length;
    wait = GAP_S;
  }
  let idle = 0;
  function takeOver() {
    idle = 0;
    if (!auto) return;
    auto = false;
    q('log').setAttribute('aria-live', 'polite'); // quiet during autoplay
  }
  // Idle time counts while no scenario runs; the visitor's own actions reset
  // it (takeOver). Then autoplay goes on from the step after theirs.
  function maybeResume(dt) {
    if (auto || reducedMotion) return;
    if (sim.running) {
      idle = 0;
      return;
    }
    idle += dt;
    if (idle < RESUME_AFTER_S) return;
    auto = true;
    nextStep = (stepIndex() + 1 + STEPS.length) % STEPS.length;
    wait = 0;
    q('log').setAttribute('aria-live', 'off');
  }

  // The tally, and the running scenario's progress on its button.
  const tally = {
    delivered: q('delivered'),
    replayed: q('replayed'),
    lost: q('lost'),
  };
  let tallyT = 0;
  function updateHud(dt) {
    const run = sim.running;
    for (const name of SCENARIOS) {
      const button = q(name);
      const mine = run?.name === name;
      button.toggleAttribute('data-running', mine);
      if (mine) button.style.setProperty('--p', (run.t / run.duration).toFixed(3));
    }
    tallyT += dt;
    if (tallyT < TALLY_EVERY_S) return;
    tallyT = 0;
    for (const key of Object.keys(tally))
      tally[key].textContent = fmt(sim.stats[key]);
    // A count turns green only once something got through: in-process,
    // a zero there is the failure.
    tally.delivered.parentNode.classList.toggle(
      'live-map__tally-item_ok',
      sim.stats.delivered > 0
    );
    tally.replayed.parentNode.classList.toggle(
      'live-map__tally-item_ok',
      sim.stats.replayed > 0
    );
    tally.lost.parentNode.classList.toggle(
      'live-map__tally-item_bad',
      sim.stats.lost > 0
    );
  }

  // Wiring
  const on = (name, action) =>
    q(name).addEventListener('click', () => {
      takeOver();
      action();
    });
  // One scenario runs at a time: choosing another ends the running one.
  function run(name) {
    sim.stop();
    if (sim.start(name)) current = SCENARIOS.indexOf(name);
  }
  for (const name of SCENARIOS) on(name, () => run(name));
  // Left and right arrows step through STEPS while the map is on screen and
  // focus is outside a text field. Up and down keep scrolling.
  document.addEventListener('keydown', event => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || !visible || event.altKey || event.ctrlKey || event.metaKey)
      return;
    if (event.target.closest?.('input, textarea, select, [contenteditable]'))
      return;
    event.preventDefault();
    takeOver();
    const base = MODES.indexOf(sim.mode) * SCENARIOS.length;
    const from = current < 0 ? base - (step > 0 ? 1 : 0) : base + current;
    const next = STEPS[(from + step + STEPS.length) % STEPS.length];
    setMode(next.mode); // resets the simulation when the server changes
    run(next.name);
  });
  // Reaching for a button pauses autoplay, so the visitor's choice comes
  // next.
  const actions = q(SCENARIOS[0]).closest('.live-map__controls');
  actions.addEventListener('pointerenter', takeOver);
  actions.addEventListener('pointerdown', takeOver);
  root.addEventListener('focusin', takeOver);
  on('mode-any', () => setMode('any'));
  on('mode-ws', () => setMode('ws'));

  new ResizeObserver(layout).observe(canvas);
  layout();
  log(
    `Simulated traffic: your app broadcasts to ${fmt(sim.onlineCount() * PER)} connections.`,
    ''
  );

  let visible = true;
  let looping = false;
  let last = 0;
  function frame(now) {
    if (!visible) {
      looping = false;
      return;
    }
    const dt = Math.min(MAX_FRAME_S, (now - last) / 1000);
    last = now;
    if (sim.geo) {
      if (auto) play(dt);
      else maybeResume(dt);
      sim.update(dt);
      renderer.draw();
    }
    updateHud(dt);
    requestAnimationFrame(frame);
  }
  function start() {
    if (looping) return;
    looping = true;
    last = performance.now();
    requestAnimationFrame(frame);
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) start();
  }).observe(root);
  start();
}
