const localDashboard = 'http://127.0.0.1:8764/';

/** A hosted build has no loopback server, so the public dashboard origin has to be set. */
export function resolveDashboardUrl(configured, hosted = false) {
  if (configured) return configured;
  if (hosted) throw new Error('DASHBOARD_URL is required for a hosted build');
  return localDashboard;
}

export function dashboardLink(destination, stage) {
  const url = new URL(destination);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('DASHBOARD_URL must be an HTTP(S) URL without credentials');
  url.hash = stage === undefined ? '/overview' : '/monitor?stage=' + encodeURIComponent(stage);
  return url.href;
}

/** Live Ethereum Sepolia dashboard (served at /live/ of the dashboard origin), opened at one of its sections. */
export function liveLink(destination, section = 'start') {
  const url = new URL('live/', dashboardLink(destination));
  url.search = '';
  url.hash = section;
  return url.href;
}
