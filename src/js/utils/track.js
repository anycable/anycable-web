// Sends an analytics event once per page view for each name and key, so held
// arrow keys and repeat clicks count once. No-op in development builds.
const sent = new Set();

export function trackOnce(name, key, props) {
  const id = `${name}|${key}`;
  if (sent.has(id) || typeof window.track !== 'function') return;
  sent.add(id);
  window.track(name, props);
}
