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
// after the previous one ends, so none is ever skipped. A visitor's choice
// plays at once, and autoplay carries on from the step after it, so every
// visitor gets to see all six. Rendering pauses while the hero is off
// screen, and with reduced motion there is no autoplay.

import { readTheme } from './theme.js';
import { logoForLightPanel } from './logo.js';
import { computeLayout } from './layout.js';
import { createSim, PER, fmt } from './sim.js';
import { createRenderer } from './draw.js';
import { trackOnce } from '../../utils/track';

const SCENARIOS = ['tunnel', 'deploy', 'storm'];
// The scenarios as the buttons name them, for analytics.
const TRACK_NAMES = {
  tunnel: 'unreliable-network',
  deploy: 'deploy',
  storm: 'reconnect-storm',
};
const MODES = ['any', 'ws'];
// The arrow keys' order: every scenario on AnyCable, then in-process.
const STEPS = MODES.flatMap(mode => SCENARIOS.map(name => ({ mode, name })));
// Autoplay pauses: before the first step; between steps; before the server
// switches, long enough to read the final counts, which the switch resets;
// and after it, so the new map settles before its first scenario.
const FIRST_S = 1;
const GAP_S = 0.6;
const BEFORE_SWITCH_S = 1.2;
const SWITCH_S = 0.8;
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

  // Autoplay: the next step of STEPS, a pause after the last one ended.
  const auto = !reducedMotion;
  let nextStep = 0; // index into STEPS
  let wait = FIRST_S;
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
    q('log').setAttribute('aria-live', 'off'); // autoplay stays quiet
    if (sim.start(step.name)) current = SCENARIOS.indexOf(step.name);
    nextStep = (nextStep + 1) % STEPS.length;
    wait = pauseAfter();
  }
  // The pause once the running scenario ends, before the next step.
  function pauseAfter() {
    return STEPS[nextStep].mode === sim.mode ? GAP_S : BEFORE_SWITCH_S;
  }
  // The visitor's choice: announced, and autoplay goes on from the step
  // after it (after the server's first, if they only switched servers).
  // Each choice is counted once per page view; autoplay never is.
  function visitorActs(action, via = 'click') {
    q('log').setAttribute('aria-live', 'polite');
    action();
    const at = MODES.indexOf(sim.mode) * SCENARIOS.length + current;
    nextStep = (at + 1 + STEPS.length) % STEPS.length;
    wait = sim.running ? pauseAfter() : SWITCH_S;
    const scenario = current >= 0 ? TRACK_NAMES[SCENARIOS[current]] : 'server-switch';
    const server = sim.mode === 'any' ? 'anycable' : 'in-process';
    trackOnce('Live map', `${server}/${scenario}`, { server, scenario, via });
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
    q(name).addEventListener('click', () => visitorActs(action));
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
    const base = MODES.indexOf(sim.mode) * SCENARIOS.length;
    const from = current < 0 ? base - (step > 0 ? 1 : 0) : base + current;
    const next = STEPS[(from + step + STEPS.length) % STEPS.length];
    visitorActs(() => {
      setMode(next.mode); // resets the simulation when the server changes
      run(next.name);
    }, 'keys');
  });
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
