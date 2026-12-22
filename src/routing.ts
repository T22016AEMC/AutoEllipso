/**
 * Path-based routing for the three top-level pages. No router library: the site only has three routes and every
 * route is served by the same index.html (Cloudflare Workers assets: not_found_handling = single-page-application).
 *
 *   /              → home (two entries, each opens in a new tab)
 *   /completeease  → the existing CompleteEASE application (App.tsx), unchanged
 *   /semilab       → the independent Semilab (SEA) page
 *   anything else  → the CompleteEASE application. Legacy deep links such as /validation/direct-link used to open the
 *                    app directly, so they keep doing so (no redirect, the URL is preserved).
 */
export type Route = 'home' | 'completeease' | 'semilab';

export const ROUTE_PATHS: Record<Route, string> = { home: '/', completeease: '/completeease', semilab: '/semilab' };

export function routeFromPath(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  if (path === '' || path === '/index.html') return 'home';
  if (path === ROUTE_PATHS.semilab || path.startsWith(ROUTE_PATHS.semilab + '/')) return 'semilab';
  return 'completeease';
}
