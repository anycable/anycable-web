import { trackOnce } from '../utils/track';

export default class TabsController {
  private readonly el: HTMLElement;

  constructor(el: HTMLElement) {
    this.el = el;
  }

  init() {
    const buttons = Array.from(
      this.el.querySelectorAll('button[data-tabs-target]')
    );

    buttons.forEach(button => {
      button.addEventListener('click', this._handleButtonClick);
    });

    if (this.el.hasAttribute('data-tabs-keys')) this._bindArrowKeys(buttons);
  }

  // With data-tabs-keys, the left and right arrow keys step through the
  // tabs, wrapping around, as they step through the hero map's scenarios.
  // Only while at least half the block is on screen, so the keys reach one
  // block at a time.
  private _bindArrowKeys(buttons: Element[]) {
    let visible = false;
    new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { threshold: 0.5 }
    ).observe(this.el);

    document.addEventListener('keydown', e => {
      const step = ({ ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[
        e.key
      ];
      if (!step || !visible || e.altKey || e.ctrlKey || e.metaKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable]'))
        return;
      e.preventDefault();
      const current = buttons.findIndex(b => b.classList.contains('active-tab'));
      const next = buttons[
        (current + step + buttons.length) % buttons.length
      ] as HTMLElement;
      if (next.dataset.tabsTarget) this._showTab(next.dataset.tabsTarget, 'keys');
    });
  }

  private _handleButtonClick = (e: Event) => {
    const target = e.currentTarget as HTMLElement;
    const tabId = target.dataset.tabsTarget;

    if (!tabId) {
      return;
    }

    this._showTab(tabId, 'click');
  };

  // With data-tabs-event, each tab a visitor opens is counted once per page
  // view under that event name.
  private _track(tabId: string, via: string) {
    const name = this.el.dataset.tabsEvent;
    if (!name) return;
    const button = this.el.querySelector(`button[data-tabs-target="${tabId}"]`);
    const tab = button?.textContent?.trim() || tabId;
    trackOnce(name, tabId, { tab, via });
  }

  private _showTab(tabId: string, via?: string) {
    if (via) this._track(tabId, via);
    const tabs = Array.from(this.el.querySelectorAll('[data-tabs-id]'));
    const buttons = Array.from(
      this.el.querySelectorAll('button[data-tabs-target]')
    );

    tabs.forEach(tab => {
      const tabEl = tab as HTMLElement;
      if (tabEl.dataset.tabsId === tabId) {
        tabEl.style.display = 'block';
      } else {
        tabEl.style.display = 'none';
      }
    });

    buttons.forEach(button => {
      const buttonEl = button as HTMLElement;
      const selected = buttonEl.dataset.tabsTarget === tabId;
      buttonEl.classList.toggle('active-tab', selected);
      buttonEl.setAttribute('aria-pressed', String(selected));
    });
  }
}
