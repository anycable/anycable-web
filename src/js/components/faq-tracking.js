import { trackOnce } from '../utils/track';

// Which pricing questions visitors open: the questions they need answered
// before trying Pro.
document.querySelectorAll('.plans-slide__faq-item > summary').forEach(summary => {
  summary.addEventListener('click', () => {
    if (summary.parentElement.open) return; // this click closes it
    const question = summary.textContent.trim();
    trackOnce('FAQ', question, { question });
  });
});
