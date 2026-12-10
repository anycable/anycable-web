// Sends an analytics event at most once per page view for each name and key:
// repeated clicks or held arrow keys count once, which keeps the numbers
// meaningful and the billed event volume flat. window.track comes from
// partials/analytics.hbs and is missing where analytics isn't loaded
// (development builds), so this does nothing there.
const sent = new Set();

export function trackOnce(name, key, props) {
  const id = `${name}|${key}`;
  if (sent.has(id) || typeof window.track !== 'function') return;
  sent.add(id);
  window.track(name, props);
}
