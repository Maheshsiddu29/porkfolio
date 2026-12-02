export function dashboardLink(destination, stage) {
  const url = new URL(destination);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('DASHBOARD_URL must be an HTTP(S) URL without credentials');
  url.hash = stage === undefined ? '/overview' : '/monitor?stage=' + encodeURIComponent(stage);
  return url.href;
}
