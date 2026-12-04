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
// The traffic is simulated (sim.js) and drawn on a canvas (draw.js). A short
// script loops on its own until the visitor reaches for the map, and starts
// again from the top once the map has sat idle for RESUME_AFTER_S. Rendering
// pauses while the hero is off screen, and with reduced motion the script does
// not autoplay.

import { readTheme } from './theme.js';
import { logoForLightPanel } from './logo.js';
import { computeLayout } from './layout.js';
import { createSim, PER, fmt } from './sim.js';
import { createRenderer } from './draw.js';

const SCENARIOS = ['tunnel', 'deploy', 'storm'];
const MODES = ['any', 'ws'];
// The arrow keys' order: every scenario on AnyCable, then in-process.
const STEPS = MODES.flatMap(mode => SCENARIOS.map(name => ({ mode, name })));
// Autoplay: [seconds into the loop, scenario name or mode switch]
const SCRIPT = [
  [2, 'tunnel'],
  [8, 'deploy'],
  [13, 'storm'],
  [20, { mode: 'ws' }],
  [22, 'tunnel'],
  [28, 'deploy'],
  [33, 'storm'],
  [45.5, { mode: 'any' }],
];
const LOOP_S = 47.5;
const RESUME_AFTER_S = 12;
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

  function setMode(mode) {
    if (!sim.setMode(mode)) return;
    q('mode-any').setAttribute('aria-pressed', String(mode === 'any'));
    q('mode-ws').setAttribute('aria-pressed', String(mode === 'ws'));
  }

  // Autoplay, until the visitor takes over
  let auto = !reducedMotion;
  let autoT = 0;
  let autoIdx = 0;
  function play(dt) {
    autoT += dt;
    while (autoIdx < SCRIPT.length && autoT >= SCRIPT[autoIdx][0]) {
      const step = SCRIPT[autoIdx][1];
      if (step.mode) setMode(step.mode);
      else if (sim.start(step)) current = SCENARIOS.indexOf(step);
      autoIdx++;
    }
    if (autoT < LOOP_S) return;
    autoT = 0;
    autoIdx = 0;
  }
  let idle = 0;
  let hovering = false;
  function takeOver() {
    idle = 0;
    if (!auto) return;
    auto = false;
    q('log').setAttribute('aria-live', 'polite'); // quiet during autoplay
  }
  // Idle time counts only while no scenario runs and the visitor is neither
  // pointing at the map nor moving through it by keyboard. A clicked button
  // keeps focus without a visible ring, and that doesn't hold the script.
  function maybeResume(dt) {
    if (auto || reducedMotion) return;
    if (sim.running || hovering || root.querySelector(':focus-visible')) {
      idle = 0;
      return;
    }
    idle += dt;
    if (idle < RESUME_AFTER_S) return;
    setMode('any');
    auto = true;
    autoT = 0;
    autoIdx = 0;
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
  let current = -1; // index of the scenario started most recently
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
  // Reaching for a button ends autoplay, so the visitor's choice comes next.
  const actions = q(SCENARIOS[0]).closest('.live-map__actions');
  actions.addEventListener('pointerenter', takeOver);
  root.addEventListener('focusin', takeOver);
  root.addEventListener('pointerenter', () => (hovering = true));
  root.addEventListener('pointerleave', () => (hovering = false));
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
