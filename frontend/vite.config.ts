import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import {createReadStream, existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
// The pinyin engine assets are runtime files, never bundled: the worker and the
// main-thread fallback import rime-core.js by URL, and the emscripten glue
// locates its wasm next to it. Only precompiled dictionaries ship; on-device
// compilation is unreliable in mobile Safari and the artifacts are reproducible
// via scripts/generate-rime-precompiled.mjs.
function rimeAssets() {
  const root = new URL('.', import.meta.url).pathname;
  const data = path.join(root, 'node_modules/@zh-keyboard/pinyin/data');
  const precompiled = path.join(root, 'src/terminal/virtual-keyboard/rime-precompiled');
  const types = new Map([
    ['.js', 'text/javascript; charset=utf-8'],
    ['.wasm', 'application/wasm'],
    ['.yaml', 'text/yaml; charset=utf-8'],
    ['.bin', 'application/octet-stream'],
  ]);
  const resolve = (url: string) => {
    try {
      const pathname = decodeURIComponent(new URL(url, 'http://hub.local').pathname);
      if (!pathname.startsWith('/rime/')) return null;
      const relative = pathname.slice('/rime/'.length);
      let file: string, base: string;
      if (relative === 'rime-core.js') {file = path.join(root, 'src/terminal/virtual-keyboard/rime-core.js'); base = file;}
      else if (relative.startsWith('precompiled/')) {base = precompiled; file = path.normalize(path.join(precompiled, relative.slice('precompiled/'.length)));}
      else if (relative === 'rime-api.js' || relative === 'rime-api.wasm') {base = data; file = path.join(data, relative);}
      else return null;
      if (base !== file && (path.relative(base, file).startsWith('..') || path.isAbsolute(path.relative(base, file)))) return null;
      if (!existsSync(file) || !statSync(file).isFile()) return null;
      return file;
    } catch {return null;}
  };
  return {
    name: 'rime-assets',
    configureServer(server: {middlewares: {use: (fn: (req: {url?: string}, res: {statusCode: number; setHeader: (name: string, value: string) => void; end: (body?: string) => void}, next: () => void) => void) => void}}) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/rime/')) return next();
        const file = resolve(req.url);
        if (!file) {res.statusCode = 404; return res.end('Not found');}
        res.setHeader('Content-Type', types.get(path.extname(file)) || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        createReadStream(file).pipe(res as never);
      });
    },
    generateBundle(this: {emitFile: (file: {type: 'asset'; fileName: string; source: Buffer | string}) => void}) {
      for (const [target, source] of [
        ['rime/rime-api.js', path.join(data, 'rime-api.js')],
        ['rime/rime-api.wasm', path.join(data, 'rime-api.wasm')],
        ['rime/rime-core.js', path.join(root, 'src/terminal/virtual-keyboard/rime-core.js')],
        ...readdirSync(precompiled).map(name => [`rime/precompiled/${name}`, path.join(precompiled, name)] as const),
      ] as const) this.emitFile({type: 'asset', fileName: target, source: readFileSync(source)});
    },
  };
}
export default defineConfig({
  // esbuild 0.25.12's syntax minifier drops the local enum variable when lowering
  // xterm's `value ||= {}` to the ES2020 target. Vim's DECRQM then throws and
  // permanently stalls xterm's write queue. Keep browser compatibility and the
  // identifier/whitespace optimizations, without that unsafe syntax rewrite.
  esbuild: {minifySyntax: false},
  plugins: [react(), rimeAssets(), {name: 'terminal-font-licenses', generateBundle() {
    const root = new URL('./node_modules/@gotty/terminal-core/', import.meta.url);
    for (const name of readdirSync(new URL('font-licenses/', root))) this.emitFile({type: 'asset', fileName: `assets/font-licenses/${name}`, source: readFileSync(new URL(`font-licenses/${name}`, root))});
    this.emitFile({type: 'asset', fileName: 'assets/font-licenses/manifest.json', source: readFileSync(new URL('font-manifest.json', root))});
  }}, {
  name: 'independent-page-bootstrap',
  transformIndexHtml: {order: 'post', handler: html => html.replace('<!--hub-bootstrap-->',
    `<style>${readFileSync(new URL('./bootstrap.css', import.meta.url), 'utf8')}</style><script id="hub-bootstrap">${readFileSync(new URL('./bootstrap.js', import.meta.url), 'utf8')}</script>`)},
}], server:{proxy:{'/api':{target:'http://127.0.0.1:8088',ws:true},'/connector':{target:'http://127.0.0.1:8088',ws:true}}}, resolve: { alias: { '@': new URL('.', import.meta.url).pathname } } });
