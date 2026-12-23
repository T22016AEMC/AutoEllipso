/**
 * Path-based routing. No router library: every route is served by the same index.html (Cloudflare Workers assets:
 * not_found_handling = single-page-application). Root.tsx turns the route into a tab of the single entry page:
 *
 *   /              → 自動擬合 (or the tab named in the hash: #manual, #before-after; #advanced and unknown hashes → 自動擬合)
 *   /completeease  → 手動擬合 (the existing CompleteEASE application, manual mode)
 *   /semilab       → Semilab 換算 (the existing Semilab before/after page and material manager)
 *   anything else  → 自動擬合 (the old 「進階工具」 tab no longer exists; its code is kept but has no entry)
 */
export type Route = 'home' | 'completeease' | 'semilab';

export const ROUTE_PATHS: Record<Route, string> = { home: '/', completeease: '/completeease', semilab: '/semilab' };

export function routeFromPath(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  if (path === '' || path === '/index.html') return 'home';
  if (path === ROUTE_PATHS.semilab || path.startsWith(ROUTE_PATHS.semilab + '/')) return 'semilab';
  if (path === ROUTE_PATHS.completeease) return 'completeease';
  return 'home';   // other old addresses (e.g. /validation/direct-link) open 自動擬合
}
