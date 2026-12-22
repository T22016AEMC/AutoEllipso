import React, {Suspense} from 'react';
import {routeFromPath} from './routing';
import HomePage from './pages/HomePage';

// Each page is its own chunk: the CompleteEASE bundle is not loaded on /semilab and vice versa.
const CompleteEaseApp = React.lazy(() => import('./App'));
const SemilabPage = React.lazy(() => import('./semilab/SemilabPage'));

export default function Root() {
  const route = routeFromPath(window.location.pathname);
  if (route === 'home') return <HomePage />;
  return (
    <Suspense fallback={<div role="status" style={{padding: 24, fontFamily: 'system-ui, sans-serif'}}>載入中…</div>}>
      {route === 'semilab' ? <SemilabPage /> : <CompleteEaseApp />}
    </Suspense>
  );
}
