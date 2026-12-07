import { trackOnce } from '../utils/track';

// The funnel step between landing and a plan click: the pricing section reached
// the upper 60% of the screen, by scrolling or through a #pricing link.
const pricing = document.getElementById('pricing');

if (pricing && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver(
    entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      trackOnce('Pricing Viewed', 'pricing');
      observer.disconnect();
    },
    { rootMargin: '0px 0px -40% 0px' },
  );
  observer.observe(pricing);
}
