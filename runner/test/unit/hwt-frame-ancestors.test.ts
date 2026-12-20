// hwt: Harry's fork. With TB_FRAME_ANCESTORS set, the signed-in site may be
// framed by those origins only; /s/ keeps DENY (convex/hwt_frame_ancestors.ts).
// Copied setup from site-no-frames.test.ts:
// The website's pages refuse to be framed by another site (convex/http.ts,
// NO_FRAMES): framed out of sight, a thread's app link and then the Open
// button of the site's own "Open this in another app?" question could be
// clicked through a page laid over them (Daybreak 139, cross-lab review,
// 17 Nov 2026). Bundles the real convex/http.ts with the real Convex router
// and static-hosting client, then serves the home page, a deep link, a
// script and a shared page (/s/) through their real handlers with a fake ctx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(path.join(ROOT, 'package.json'));
// esbuild comes with the repo's own packages, which a runner's release
// build (runner/ only, src/update.ts) doesn't install: there it's skipped.
let esbuild: typeof import('esbuild') | undefined;
try {
  esbuild = require('esbuild') as typeof import('esbuild');
} catch {
  esbuild = undefined;
}

type Handler = (ctx: unknown, request: Request) => Promise<Response>;
type Router = { lookup: (path: string, method: 'GET') => readonly [{ _handler: Handler }, string, string] | null };

async function router(): Promise<Router> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-no-frames-'));
  const out = path.join(dir, 'http.mjs');
  await esbuild!.build({ entryPoints: [path.join(ROOT, 'convex/http.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent', nodePaths: [path.join(ROOT, 'node_modules')] });
  try {
    return (await import(pathToFileURL(out).href)).default as Router;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const HTML = '<!doctype html><html><head><title>Threadbear</title></head><body></body></html>';

// What the handlers read: the page from storage, no shared thread's card.
const ctx = {
  runQuery: async (_fn: unknown, args: { path?: string; slug?: string }) => {
    if (args.slug !== undefined) return null;
    const isJs = args.path?.endsWith('.js');
    return { appStorageId: 'file', contentType: isJs ? 'text/javascript' : 'text/html; charset=utf-8', etag: '"e"' };
  },
  storage: { get: async () => new Blob([HTML]) },
};


const LAB = 'https://everyapp-lab.thegenderhormoneclinic.com';

// Imported as this file is: a module that fails to load fails the test
// rather than passing it unrun (19 Dec review, finding 14).
test('the allowlist takes https origins only', async () => {
  const { frameAncestors } = (await import(pathToFileURL(path.join(ROOT, 'convex/hwt_frame_ancestors.ts')).href)) as typeof import('../../../convex/hwt_frame_ancestors.ts');
  assert.deepEqual(frameAncestors(`${LAB} ${LAB}/ http://x.example https://*.example https://a.example/path,https://b.example`), [LAB, 'https://b.example']);
  assert.deepEqual(frameAncestors(undefined), []);
});

test('with TB_FRAME_ANCESTORS set the site may be framed by those origins, the shared page still may not', { skip: !esbuild && "the repo's packages aren't installed" }, async () => {
  const http = await router();
  const before = process.env.TB_FRAME_ANCESTORS;
  process.env.TB_FRAME_ANCESTORS = LAB;
  try {
    for (const p of ['/', '/t/abc', '/assets/index.js']) {
      const res = await http.lookup(p, 'GET')![0]._handler(ctx, new Request(`https://site.example${p}`));
      assert.equal(res.headers.get('x-frame-options'), null, p);
      assert.equal(res.headers.get('content-security-policy'), `frame-ancestors 'self' ${LAB}`, p);
    }
    const shared = await http.lookup('/s/some-slug', 'GET')![0]._handler(ctx, new Request('https://site.example/s/some-slug'));
    assert.equal(shared.headers.get('x-frame-options'), 'DENY');
    assert.equal(shared.headers.get('content-security-policy'), "frame-ancestors 'none'");
  } finally {
    if (before === undefined) delete process.env.TB_FRAME_ANCESTORS;
    else process.env.TB_FRAME_ANCESTORS = before;
  }
});

// Our copy of NO_FRAMES (convex/hwt_frame_ancestors.ts, kept apart to stay out
// of an import cycle) is what a page gets when TB_FRAME_ANCESTORS holds
// nothing valid. It must be Mike's exactly, so a tightening of his follows.
test("with nothing valid in TB_FRAME_ANCESTORS every page gets exactly the site's own no-frames headers", { skip: !esbuild && "the repo's packages aren't installed" }, async () => {
  const http = await router();
  const before = process.env.TB_FRAME_ANCESTORS;
  const headersFor = async (value: string | undefined) => {
    if (value === undefined) delete process.env.TB_FRAME_ANCESTORS;
    else process.env.TB_FRAME_ANCESTORS = value;
    const res = await http.lookup('/', 'GET')![0]._handler(ctx, new Request('https://site.example/'));
    return { xfo: res.headers.get('x-frame-options'), csp: res.headers.get('content-security-policy') };
  };
  try {
    const upstream = await headersFor(undefined);
    assert.ok(upstream.xfo || upstream.csp, 'the site sends no-frames headers');
    assert.deepEqual(await headersFor('http://not-https.example https://*.wild.example'), upstream);
  } finally {
    if (before === undefined) delete process.env.TB_FRAME_ANCESTORS;
    else process.env.TB_FRAME_ANCESTORS = before;
  }
});
