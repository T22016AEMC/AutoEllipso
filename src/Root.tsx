import {routeFromPath} from './routing';
import UnifiedPage, {tabFromHash, TAB_HASH, UnifiedTab} from './unified/UnifiedPage';

/**
 * One entry page for everything (src/unified/UnifiedPage). The old addresses still work and open the matching tab:
 *   /completeease → 手動擬合, /semilab → 前 → 後 (the address is rewritten to /#manual, /#before-after);
 *   other legacy deep links (e.g. /validation/direct-link) opened the full CompleteEASE application before, so they open
 *   進階工具 → CompleteEASE 舊自動擬合 (the same application, unchanged) with the address kept.
 */
export default function Root() {
  const route = routeFromPath(window.location.pathname);
  // #empty: the CompleteEASE "clear this tab's data" button reloads with it (on / it returns to 手動擬合)
  let tab: UnifiedTab = window.location.hash === '#empty' ? 'manual' : tabFromHash(window.location.hash) ?? 'auto';
  if (route === 'completeease' || route === 'semilab') {
    const path = window.location.pathname.replace(/\/+$/, '').toLowerCase();
    if (path === '/completeease' || path === '/semilab') {
      tab = route === 'semilab' ? 'ba' : 'manual';
      window.history.replaceState(null, '', '/' + TAB_HASH[tab]);
    } else tab = route === 'semilab' ? 'ba' : 'advanced';
  }
  return <UnifiedPage initialTab={tab} />;
}
