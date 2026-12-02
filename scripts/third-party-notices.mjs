// Writes THIRD-PARTY-NOTICES.txt: the license notices for every npm package bundled into the
// frontend and every Rust crate compiled into the app. `tauri build` runs this first (see
// beforeBuildCommand in src-tauri/tauri.conf.json) and ships the file in the app's Resources.
//
// Usage: node scripts/third-party-notices.mjs [--target <rust target triple>]
// The Rust crates are those for this machine's target unless --target is given.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = join(ROOT, 'THIRD-PARTY-NOTICES.txt');
const LICENSE_FILE = /^(licen[cs]e|copying|copyright|unlicense)([-._].*)?$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;
/** Helper code Vite and Rolldown insert into the bundle as virtual modules. */
const VIRTUAL_MODULE_PACKAGES = { '\0vite/': 'vite', '\0rolldown/': 'rolldown' };
const RULE = '='.repeat(80);

/**
 * License texts for packages that publish none, taken from their source repositories at the commit
 * the bundled version was released from (files in scripts/upstream-licenses/). A package's own
 * license files take precedence, should a later version ship them.
 */
const UPSTREAM_DIR = join(ROOT, 'scripts', 'upstream-licenses');
const UPSTREAM_LICENSES = [
  {
    packages: ['alloc-stdlib'],
    source: 'https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE',
    files: ['alloc-no-stdlib-LICENSE.txt'],
  },
  {
    packages: [
      'objc2', 'block2', 'objc2-encode', 'objc2-foundation', 'dispatch2', 'objc2-app-kit', 'objc2-core-foundation',
      'objc2-core-graphics', 'objc2-exception-helper', 'objc2-io-surface', 'objc2-quartz-core', 'objc2-web-kit',
    ],
    usedUnder: 'MIT',
    source: 'https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md',
    note: 'The objc2 repository publishes no copyright line. Its crates name Mads Marquart as author (dispatch2 also names Mary). The repository\'s LICENSE.md, below, sets each crate\'s license; the MIT terms follow it.',
    files: ['objc2-LICENSE.md', 'MIT.txt'],
  },
  {
    packages: ['selectors'],
    source: 'https://www.mozilla.org/MPL/2.0/',
    note: 'The servo/stylo repository publishes no license file; each of its source files carries the MPL-2.0 header. The standard MPL-2.0 text follows.',
    files: ['MPL-2.0.txt'],
  },
  {
    packages: ['standardwebhooks'],
    source: 'https://github.com/standard-webhooks/standard-webhooks/blob/3b5bba8accdfa67bf8f57d2237eac734386c8092/LICENSE',
    note: 'The npm package declares MIT but includes no license text. The only license its repository publishes is Apache-2.0, reproduced below.',
    files: ['standard-webhooks-LICENSE.txt'],
  },
];

const target = argValue('--target') ?? hostTarget();
const npm = await bundledNpmPackages();
const crates = compiledCrates(target);
writeFileSync(OUTPUT, render(npm, crates, target));

const missing = [...npm, ...crates].filter(p => p.texts.length === 0);
console.log(`Wrote ${OUTPUT}: ${npm.length} npm packages, ${crates.length} Rust crates (${target}).`);
if (missing.length > 0) {
  console.log(`No license text for: ${missing.map(label).join(', ')}`);
  console.log('Add their license from the source repository to UPSTREAM_LICENSES in this script.');
}

/** npm packages with code in the production bundle, found by running the real Vite build in memory. */
async function bundledNpmPackages() {
  const result = await build({
    root: ROOT,
    configFile: join(ROOT, 'vite.config.ts'),
    logLevel: 'error',
    build: { write: false, emptyOutDir: false },
  });
  const dirs = new Set();
  for (const { output } of [result].flat()) {
    for (const item of output) {
      if (item.type !== 'chunk') continue;
      for (const id of item.moduleIds) {
        const dir = packageDir(id);
        if (dir) dirs.add(dir);
      }
    }
  }
  const packages = new Map();
  for (const dir of dirs) {
    if (!existsSync(join(dir, 'package.json'))) {
      console.warn(`Skipping ${dir}: no package.json`);
      continue;
    }
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const key = `${pkg.name}@${pkg.version}`;
    if (packages.has(key)) continue;
    packages.set(key, withTexts({
      name: pkg.name,
      version: pkg.version,
      license: npmLicense(pkg),
      dir,
      url: `https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`,
    }));
  }
  return sorted([...packages.values()]);
}

/** The node_modules package directory a bundled module comes from, or undefined for the app's own code. */
function packageDir(moduleId) {
  for (const [prefix, name] of Object.entries(VIRTUAL_MODULE_PACKAGES)) {
    if (moduleId.startsWith(prefix)) return join(ROOT, 'node_modules', name);
  }
  if (moduleId.startsWith('\0')) return undefined;
  const path = moduleId.split('?')[0].replace(/\\/g, '/');
  const marker = '/node_modules/';
  const start = path.lastIndexOf(marker);
  if (start < 0) return undefined;
  const parts = path.slice(start + marker.length).split('/');
  return path.slice(0, start + marker.length) + parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
}

function npmLicense(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map(l => l.type ?? l).join(' OR ');
  return 'UNKNOWN';
}

/** Crates linked into the app binary: normal dependencies only, since build scripts and dev-dependencies don't ship. */
function compiledCrates(triple) {
  const metadata = JSON.parse(execFileSync('cargo', [
    'metadata', '--format-version', '1', '--filter-platform', triple,
    '--manifest-path', join(ROOT, 'src-tauri', 'Cargo.toml'),
  ], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 }));
  const packages = new Map(metadata.packages.map(p => [p.id, p]));
  const nodes = new Map(metadata.resolve.nodes.map(n => [n.id, n]));
  const included = new Set();
  const pending = [metadata.resolve.root];
  while (pending.length > 0) {
    for (const dep of nodes.get(pending.pop()).deps) {
      if (included.has(dep.pkg) || !dep.dep_kinds.some(k => k.kind === null)) continue;
      included.add(dep.pkg);
      pending.push(dep.pkg);
    }
  }
  return sorted([...included]
    .map(id => packages.get(id))
    .filter(p => p.source) // registry or git crates, not local paths
    .map(p => withTexts({
      name: p.name,
      version: p.version,
      license: p.license ?? (p.license_file ? 'see license text' : 'UNKNOWN'),
      licenseFile: p.license_file,
      dir: dirname(p.manifest_path),
      url: p.source.startsWith('registry+') ? `https://crates.io/crates/${p.name}/${p.version}` : p.repository ?? p.source,
    })));
}

/**
 * Adds the license and NOTICE texts shipped in the package. Where the package offers a choice of
 * licenses (e.g. "MIT OR Apache-2.0"), only the MIT text is kept: it is the shortest to reproduce.
 */
function withTexts(pkg) {
  let files = [];
  try {
    files = readdirSync(pkg.dir).filter(f => statSync(join(pkg.dir, f)).isFile());
  } catch {
    // Unreadable directory: reported as having no license file.
  }
  let licenses = files.filter(f => LICENSE_FILE.test(f));
  if (pkg.licenseFile && !licenses.includes(pkg.licenseFile)) licenses.push(pkg.licenseFile);
  const notices = files.filter(f => NOTICE_FILE.test(f));
  const read = file => normalize(readFileSync(join(pkg.dir, file), 'utf8'));

  let usedUnder = pkg.license;
  const isChoice = /\bOR\b|\//.test(pkg.license) && !/\bAND\b/.test(pkg.license);
  if (isChoice && /\bMIT\b/.test(pkg.license) && licenses.length > 1) {
    const mit = licenses.filter(f => /mit/i.test(f) || /Permission is hereby granted/.test(read(f)));
    if (mit.length > 0) {
      licenses = mit;
      usedUnder = 'MIT';
    }
  }
  const texts = [...licenses, ...notices].map(read).filter(Boolean);
  const upstream = UPSTREAM_LICENSES.find(u => u.packages.includes(pkg.name));
  if (texts.length === 0 && upstream) {
    return { ...pkg, usedUnder: upstream.usedUnder ?? pkg.license, texts: [upstreamText(upstream)] };
  }
  return { ...pkg, usedUnder, texts };
}

function upstreamText({ note, source, files }) {
  const contents = files.map(file => normalize(readFileSync(join(UPSTREAM_DIR, file), 'utf8')));
  return [note && wrap(note).join('\n'), `Source: ${source}`, ...contents].filter(Boolean).join('\n\n');
}

function render(npmPackages, rustCrates, triple) {
  const lines = [
    'Third-Party Software Notices for molstar-desktop',
    RULE,
    '',
    ...wrap('molstar-desktop includes the open-source software listed below. Each component belongs to its authors and is used under the license shown. The full license texts follow the list.'),
    '',
    ...wrap(`This file is generated by scripts/third-party-notices.mjs; do not edit it by hand. Rust crates are those compiled for ${triple}.`),
    '',
    '',
    'JavaScript packages (bundled into the app\'s interface)',
    '-'.repeat(80),
    ...npmPackages.map(componentLine),
    '',
    'Rust crates (compiled into the app)',
    '-'.repeat(80),
    ...rustCrates.map(componentLine),
    '',
    '',
    'LICENSE TEXTS',
    RULE,
  ];

  // Identical texts (e.g. the standard Apache-2.0 license) are printed once, with every package they cover.
  const groups = new Map();
  for (const pkg of [...npmPackages, ...rustCrates]) {
    for (const text of pkg.texts) {
      if (!groups.has(text)) groups.set(text, []);
      groups.get(text).push(label(pkg));
    }
  }
  for (const [text, owners] of groups) {
    lines.push('', RULE, ...wrap(`Applies to: ${owners.join(', ')}`), RULE, '', text, '');
  }

  const missing = [...npmPackages, ...rustCrates].filter(p => p.texts.length === 0);
  if (missing.length > 0) {
    lines.push('', RULE, ...wrap('The published source of these components includes no license file. They are used under the license their authors declared, shown in brackets, and their source is available at the address given for them in the list above:'), RULE, '');
    lines.push(...missing.map(p => `  ${label(p)} (${p.license})`), '');
  }
  return lines.join('\n');
}

function componentLine(pkg) {
  const license = pkg.usedUnder === pkg.license ? pkg.license : `${pkg.usedUnder}, chosen from ${pkg.license}`;
  return `  ${label(pkg)}  [${license}]  ${pkg.url}`;
}

function label(pkg) {
  return `${pkg.name} ${pkg.version}`;
}

function sorted(packages) {
  const key = p => `${p.name}\0${p.version}`;
  return packages.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

function normalize(text) {
  return text.replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd()).join('\n').trim();
}

function wrap(text, width = 80) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function hostTarget() {
  return /^host: (.+)$/m.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))[1].trim();
}

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
