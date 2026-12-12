# hwt: frame allowlist for the website (Harry's fork, 12 Dec 2026)

Not upstream. Upstream sends every website page with `X-Frame-Options: DENY`
and `frame-ancestors 'none'` (`NO_FRAMES` in `convex/http.ts`). Harry's
EveryApp Lab shows the website inside a card, so the fork lets the signed-in
site's pages be framed by the origins in the deployment env var
`TB_FRAME_ANCESTORS` (https origins only, space- or comma-separated, no paths
or wildcards).

- Code: `convex/hwt_frame_ancestors.ts`; two `// hwt:` lines in
  `convex/http.ts` (the import, and the static-routes wrapper picking
  `siteFrames` when the variable is set, else upstream's `noFrames`).
- Set: `npx convex env set TB_FRAME_ANCESTORS https://everyapp-lab.thegenderhormoneclinic.com --prod`
  (env changes apply without a deploy).
- Unset (`npx convex env remove TB_FRAME_ANCESTORS --prod`), or with nothing
  valid in it, every page is DENY exactly as upstream.
- Shared pages (`/s/`) and hosted artifacts keep DENY always.
- Sign-in inside a frame: Chrome partitions a framed site's storage by the
  top-level site, so the card in the Lab needs its own sign-in (a one-use
  `#code=` link opened inside the frame), separate from a normal tab. The
  EveryApp Lab desktop app's webview is a top-level page in its own
  partition, so it needs one sign-in there too.
- Tests: `runner/test/unit/hwt-frame-ancestors.test.ts` (plus upstream's
  `site-no-frames.test.ts`, unchanged and passing).
- Take it out: delete the file, the test and the two `// hwt:` lines.
