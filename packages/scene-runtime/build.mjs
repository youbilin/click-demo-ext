import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
const root = dirname(fileURLToPath(import.meta.url)), engineRoot = resolve(root, '../engine');
const require = createRequire(join(engineRoot, 'package.json'));
const { build } = require('esbuild');
mkdirSync(join(root, 'dist'), { recursive: true });
await build({ entryPoints: { three: join(root, 'vendor/three.js'), shiki: join(root, 'vendor/shiki.js'), 'd3-shape': join(root, 'vendor/d3-shape.js'), fonts: join(root, 'fonts.css') },
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', outdir: join(root, 'dist'), nodePaths: [join(engineRoot, 'node_modules')],
  minify: true, splitting: true, legalComments: 'eof', loader: { '.woff2': 'file', '.woff': 'file' }, assetNames: 'fonts/[name]-[hash]' });
console.log('Built offline scene libraries and fonts.');
