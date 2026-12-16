// Extra invalidations for the custom library and subscriptions. Leave common source
// and shelf writes to affectedNavigationQuery so upstream can extend them in place.
export function affectsCustomNavigation(mutation: string, query: string) {
  if (/^\/api\/v1\/books\/[^/]+\/(subscription|refresh)$/.test(mutation))
    return query.startsWith('/api/v1/subscriptions');
  if (/^\/api\/v1\/books\/[^/]+\/(metadata|cover-source)(?:\/|$)/.test(mutation))
    return /^\/api\/v1\/library\/(browse|facets)(?:[/?]|$)/.test(query);
  if (/^\/api\/v1\/sources\/[^/]+\/(?:acquire|acquired\/[^/]+)(?:\?|$)/.test(mutation))
    return query.startsWith('/api/v1/library/browse');
  return false;
}
