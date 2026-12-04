// Sends a Plausible custom event at most once per page view for each name
// and key: repeated clicks or held arrow keys count once, which keeps the
// numbers meaningful and the billed event volume flat. Does nothing where
// analytics isn't loaded (development builds).
const sent = new Set();

export function trackOnce(name, key, props) {
  const id = `${name}|${key}`;
  if (sent.has(id) || typeof window.plausible !== 'function') return;
  sent.add(id);
  window.plausible(name, { props });
}
