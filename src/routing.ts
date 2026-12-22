/**
 * Path-based routing. No router library: every route is served by the same index.html (Cloudflare Workers assets:
 * not_found_handling = single-page-application). Root.tsx turns the route into a tab of the single entry page:
 *
 *   /              → 自動擬合 (or the tab named in the hash: #manual, #before-after, #advanced)
 *   /completeease  → 手動擬合 (the existing CompleteEASE application, manual mode)
 *   /semilab       → 前 → 後 (the existing Semilab before/after page and material manager)
 *   anything else  → 進階工具 (the full CompleteEASE application). Legacy deep links such as /validation/direct-link
 *                    used to open that application directly, so they keep doing so (the URL is preserved).
 */
export type Route = 'home' | 'completeease' | 'semilab';

export const ROUTE_PATHS: Record<Route, string> = { home: '/', completeease: '/completeease', semilab: '/semilab' };

export function routeFromPath(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  if (path === '' || path === '/index.html') return 'home';
  if (path === ROUTE_PATHS.semilab || path.startsWith(ROUTE_PATHS.semilab + '/')) return 'semilab';
  return 'completeease';
}
