// "What happens when…": plays each message diagram as a timeline.
// The SVG markup is the finished picture (no JS, reduced motion). Here a
// clock runs across the slots: an element with data-i appears when the
// clock reaches it, and held messages (data-r, their order) turn green one
// by one once the event is over, which is the replay. Both outcomes of a
// situation share one clock, so they can be compared beat by beat.

const SLOT_MS = 240; // one message slot
const REPLAY_GAP = 0.35; // slots between two replayed messages
const HOLD_MS = 2600; // the finished picture, before the next pass

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

function setup(row) {
  const svgs = [...row.querySelectorAll('svg[data-anim]')];
  if (!svgs.length) return;
  const d = svgs[0].dataset;
  const x0 = +d.x0;
  const step = +d.step;
  const slots = +d.slots;
  const replayAt = +d.replay;
  const items = svgs.flatMap((svg) =>
    [...svg.querySelectorAll('[data-i]')].map((el) => ({
      el,
      i: +el.dataset.i,
      r: el.dataset.r === undefined ? -1 : +el.dataset.r,
    })),
  );
  const cursors = svgs.map((svg) => svg.querySelector('.s-now'));
  const held = items.filter((it) => it.r >= 0);
  const lastReplay = held.length ? Math.max(...held.map((it) => it.r)) : 0;
  const end = Math.max(slots, replayAt + 0.6 + lastReplay * REPLAY_GAP + 1);
  const passMs = end * SLOT_MS + HOLD_MS;

  let raf = 0;
  let start = 0;
  let visible = false;

  function frame(now) {
    const t = ((now - start) % passMs) / SLOT_MS - 0.5;
    for (const it of items) {
      it.el.classList.toggle('is-off', t < it.i);
      if (it.r >= 0) {
        it.el.classList.toggle('is-replayed', t >= replayAt + 0.6 + it.r * REPLAY_GAP);
      }
    }
    const x = x0 + Math.max(t, 0) * step;
    for (const c of cursors) {
      c.setAttribute('x1', x);
      c.setAttribute('x2', x);
      c.classList.toggle('is-on', t >= 0 && t < slots - 0.5);
    }
    raf = requestAnimationFrame(frame);
  }

  function play() {
    if (raf || reduced.matches) return;
    row.classList.add('is-playing');
    start = performance.now();
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
    row.classList.remove('is-playing');
    for (const it of items) it.el.classList.remove('is-off', 'is-replayed');
  }

  new IntersectionObserver(
    ([entry]) => {
      visible = entry.isIntersecting;
      if (visible) play();
      else stop();
    },
    { threshold: 0.4 },
  ).observe(row);

  reduced.addEventListener('change', () => {
    stop();
    if (visible) play();
  });
}

document.querySelectorAll('.about-slide__case').forEach(setup);
