// hwt: Harry's fork (12 Dec 2026), not upstream. docs/hwt-frame-ancestors.md.
// The signed-in site's pages may be framed by the origins listed in the
// deployment env var TB_FRAME_ANCESTORS (space- or comma-separated https
// origins, no paths, no wildcards), e.g. his EveryApp Lab. Unset or empty
// (or with nothing valid in it), every page keeps NO_FRAMES exactly as
// upstream. Shared pages (/s/) and hosted artifacts never use this.
// The same as NO_FRAMES in http.ts (kept here so the two files don't import each other).
const NO_FRAMES = { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" } as const;

export function frameAncestors(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const item of (raw ?? '').split(/[\s,]+/)) {
    if (!item) continue;
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.hostname.includes('*')) continue;
    if (url.origin !== item.replace(/\/$/, '')) continue; // an origin only, nothing after it
    if (!out.includes(url.origin)) out.push(url.origin);
  }
  return out;
}

/** The site's pages: NO_FRAMES, or frame-ancestors 'self' plus the allowlist. */
export function siteFrames(response: Response, raw: string | undefined = process.env.TB_FRAME_ANCESTORS): Response {
  const allowed = frameAncestors(raw);
  const headers = new Headers(response.headers);
  if (allowed.length === 0) {
    for (const [k, value] of Object.entries(NO_FRAMES)) headers.set(k, value);
  } else {
    headers.delete('X-Frame-Options');
    headers.set('Content-Security-Policy', `frame-ancestors 'self' ${allowed.join(' ')}`);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
