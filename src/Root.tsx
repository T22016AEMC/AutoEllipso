import {routeFromPath} from './routing';
import UnifiedPage, {tabFromHash, TAB_HASH, UnifiedTab} from './unified/UnifiedPage';

/**
 * One entry page for everything (src/unified/UnifiedPage). Three tabs: 自動擬合, 手動擬合, Semilab 換算.
 * The old addresses still work and open the matching tab:
 *   /completeease → 手動擬合, /semilab → Semilab 換算 (the address is rewritten to /#manual, /#before-after);
 *   #advanced, other hashes and other old paths (e.g. /validation/direct-link) → 自動擬合.
 */
export default function Root() {
  const route = routeFromPath(window.location.pathname);
  // #empty: the CompleteEASE "clear this tab's data" button used to reload with it (it returns to 手動擬合)
  let tab: UnifiedTab = window.location.hash === '#empty' ? 'manual' : tabFromHash(window.location.hash) ?? 'auto';
  if (route === 'completeease' || route === 'semilab') {
    tab = route === 'semilab' ? 'ba' : 'manual';
    window.history.replaceState(null, '', '/' + TAB_HASH[tab]);
  }
  return <UnifiedPage initialTab={tab} />;
}
