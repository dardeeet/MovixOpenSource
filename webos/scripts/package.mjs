#!/usr/bin/env node
/**
 * Assemble l'appli LG webOS à partir de `dist-webos/` (produit par
 * `vite build --mode webos`) puis la passe à `ares-package`.
 *
 *   node webos/scripts/package.mjs [--no-package]
 *
 * Variables : WEBOS_APP_ID (com.movix.tv par défaut), WEBOS_APP_VERSION
 * (x.y.z, 1.0.0 par défaut).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const webosDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rootDir = resolve(webosDir, '..');
const distDir = join(rootDir, 'dist-webos');
const appDir = join(webosDir, 'build', 'app');
const serviceDir = join(webosDir, 'build', 'service');
const outDir = join(webosDir, 'build');

// Fichiers propres à l'hébergement web, ou trop lourds : les avatars et
// vidéos sont servis par le site (voir WEBOS_REMOTE_PUBLIC_DIRS dans
// src/platform/webosIpk.ts, à garder en phase).
const EXCLUDED = new Set([
  'avatars',
  'videos',
  '_headers',
  '_redirects',
  '_routes.json',
  'sitemap.xml',
  'robots.txt',
  'llms.txt',
  'sw.js',
  'stats.html',
]);

if (!existsSync(join(distDir, 'index.html'))) {
  console.error('dist-webos/index.html introuvable : lancer d’abord `npm run build:webos`.');
  process.exit(1);
}

const index = readFileSync(join(distDir, 'index.html'), 'utf-8');
if (/<script[^>]+type="module"/.test(index)) {
  console.error('index.html contient des scripts module, refusés sous file:// sur webOS. Vérifier le mode `webos` de vite.config.ts.');
  process.exit(1);
}

rmSync(appDir, { recursive: true, force: true });
mkdirSync(appDir, { recursive: true });
cpSync(distDir, appDir, {
  recursive: true,
  filter: (src) => {
    const rel = src.slice(distDir.length + 1).split(/[\\/]/)[0];
    return !EXCLUDED.has(rel);
  },
});

for (const file of ['icon.png', 'largeIcon.png', 'splash.png']) {
  cpSync(join(webosDir, 'assets', file), join(appDir, file));
}

const appinfo = JSON.parse(readFileSync(join(webosDir, 'appinfo.json'), 'utf-8'));
if (process.env.WEBOS_APP_ID) appinfo.id = process.env.WEBOS_APP_ID;
if (process.env.WEBOS_APP_VERSION) {
  if (!/^\d+\.\d+\.\d+$/.test(process.env.WEBOS_APP_VERSION)) {
    console.error('WEBOS_APP_VERSION doit être de la forme x.y.z');
    process.exit(1);
  }
  appinfo.version = process.env.WEBOS_APP_VERSION;
}
writeFileSync(join(appDir, 'appinfo.json'), `${JSON.stringify(appinfo, null, 2)}\n`);
// Service JS (relais vers la Main API, voir webos/service/index.js). Son
// identifiant doit commencer par celui de l'appli.
rmSync(serviceDir, { recursive: true, force: true });
cpSync(join(webosDir, 'service'), serviceDir, { recursive: true });
const serviceId = `${appinfo.id}.service`;
for (const file of ['services.json', 'package.json']) {
  const path = join(serviceDir, file);
  const data = JSON.parse(readFileSync(path, 'utf-8'));
  if (file === 'services.json') {
    data.id = serviceId;
    data.services[0].name = serviceId;
  } else {
    data.name = serviceId;
    data.version = appinfo.version;
  }
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}
console.log(`Appli assemblée dans ${appDir}, service dans ${serviceDir} (${appinfo.id} ${appinfo.version})`);

if (process.argv.includes('--no-package')) process.exit(0);

const result = spawnSync('ares-package', [appDir, serviceDir, '--outdir', outDir, '--no-minify'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.error) {
  console.error('ares-package introuvable : `npm install -g @webos-tools/cli`, ou relancer avec --no-package.');
  process.exit(1);
}
process.exit(result.status ?? 1);
