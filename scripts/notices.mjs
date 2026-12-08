#!/usr/bin/env node
// Prints src/notice/notices.pug: the open-source components compiled into the
// AnyCable Pro release binaries, each with its license text.
//
// Usage:
//   node scripts/notices.mjs <path to an anycable-go-pro checkout at a release tag> > src/notice/notices.pug
//
// Needs `go` on PATH (the checkout's go.mod selects the toolchain) and network
// access to the Go module proxy, GitHub and the npm registry.
//
// Where the list comes from:
// - Go modules: `go list -deps` of the release's main package, for every
//   GOOS/GOARCH/tags combination built by .github/workflows/pro-release-binaries.yml.
//   Modules used only by tests or tools are not compiled in, so they don't appear.
//   License files are taken from each module root and from any directory between
//   a compiled package and its module root (nested third-party code).
// - Code copied into the Pro repository itself: compiled packages whose source
//   says "Forked from" or "Copied from" a GitHub repository.
// - Go standard library and runtime: $GOROOT/LICENSE of the toolchain go.mod selects.
// - mruby (linked into the -mrb binaries): the version vendorlib/go-mruby/Makefile
//   builds, plus the mrbgems etc/build_config.rb adds from GitHub.
// - The admin UI files embedded with go:embed: the Lit packages bundled into
//   admin/ui/assets/anycable-elements.js, minireset.css, and the Tailwind CSS
//   build (Preflight included) the release workflow generates.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { gunzipSync } from 'node:zlib';

const pro = process.argv[2];
if (!pro || !existsSync(join(pro, 'go.mod'))) {
  console.error('usage: node scripts/notices.mjs <anycable-go-pro checkout>');
  process.exit(1);
}

const read = p => readFileSync(join(pro, p), 'utf8');
const fail = msg => {
  console.error(`notices: ${msg}`);
  process.exit(1);
};
const go = (args, env = {}) =>
  execFileSync('go', args, {
    cwd: pro,
    env: { GOFLAGS: '-mod=mod', ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

const LICENSE_FILE =
  /^(licen[cs]e|copying|notice|copyright|unlicense)([-._].*)?$/i;

// --- Release build matrix ---------------------------------------------------

function releaseTargets() {
  const wf = read('.github/workflows/pro-release-binaries.yml');
  const suffixes = [
    ...(wf.match(/suffix:\s*\n((?:\s*-\s*\S+\s*\n)+)/)?.[1] ?? '').matchAll(
      /-\s*(\S+)/g
    ),
  ].map(m => m[1]);
  const targets = new Map();
  for (const m of wf.matchAll(
    /GOOS=(\S+) GOARCH=(\S+) go build( -tags (\S+))?[^\n]* (\S+\.go)\s*$/gm
  )) {
    const [, goos, goarch, , tags = '', main] = m;
    const arches = goarch.includes('matrix.suffix') ? suffixes : [goarch];
    for (const arch of arches) {
      const key = `${goos}/${arch}/${tags}`;
      targets.set(key, {
        goos,
        goarch: arch,
        tags,
        main: `./${dirname(main)}`,
      });
    }
  }
  if (targets.size === 0)
    fail('no go build lines found in the release workflow');
  return [...targets.values()];
}

// --- Go modules -------------------------------------------------------------

function licenseFiles(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => LICENSE_FILE.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map(f => join(dir, f));
}

const mainPackageDirs = new Set();

function goModules(targets) {
  const mainModule = go(['list', '-m']).trim();
  const modules = new Map();
  for (const t of targets) {
    const env = {
      GOOS: t.goos,
      GOARCH: t.goarch,
      CGO_ENABLED: t.tags.split(',').includes('mrb') ? '1' : '0',
    };
    const fmt =
      '{{.Dir}}\t{{with .Module}}{{.Path}}\t{{.Version}}\t{{.Dir}}\t{{with .Replace}}{{.Path}}{{end}}{{end}}';
    const args = ['list', '-deps', '-f', fmt];
    if (t.tags) args.push('-tags', t.tags);
    args.push(t.main);
    for (const line of go(args, env).trim().split('\n')) {
      const [pkgDir, path, version, modDir, replace] = line.split('\t');
      if (path === mainModule) mainPackageDirs.add(pkgDir);
      if (!path || path === mainModule) continue;
      const key = `${path}@${version}`;
      if (!modules.has(key)) {
        modules.set(key, { path, version, modDir, replace, files: new Set() });
      }
      const mod = modules.get(key);
      for (let d = pkgDir; ; d = dirname(d)) {
        licenseFiles(d).forEach(f => mod.files.add(f));
        if (d === modDir || d === dirname(d) || !d.startsWith(modDir)) break;
      }
    }
  }
  // The release builds with the toolchain go.mod selects.
  const goMod = read('go.mod');
  const goVersion =
    goMod.match(/^toolchain\s+(\S+)/m)?.[1] ??
    `go${goMod.match(/^go\s+(\S+)/m)[1]}`;
  const goroot = go(['env', 'GOROOT']).trim();
  const entries = [...modules.values()].map(m => {
    const files = [...m.files].sort((a, b) => {
      const da = relative(m.modDir, a).split('/').length;
      const db = relative(m.modDir, b).split('/').length;
      return da - db || a.localeCompare(b);
    });
    if (files.length === 0)
      fail(`no license file found for ${m.path}@${m.version}`);
    return {
      name: m.path,
      version: m.replace?.startsWith('./')
        ? `${m.version} (vendored fork in ${m.replace})`
        : m.version,
      files: files.map(f => ({
        label: relative(m.modDir, f),
        text: readFileSync(f, 'utf8'),
      })),
    };
  });
  entries.push({
    name: 'Go standard library and runtime',
    version: goVersion,
    files: [
      { label: 'LICENSE', text: readFileSync(join(goroot, 'LICENSE'), 'utf8') },
    ],
  });
  return entries;
}

// --- Third-party code copied into the Pro repository -------------------------

// A compiled package of the main module that says it was forked or copied
// from a GitHub repository: use the license file next to it, or else the
// upstream repository's LICENSE at the referenced revision.
async function copiedCodeEntries() {
  const entries = [];
  for (const dir of [...mainPackageDirs].sort()) {
    const sources = readdirSync(dir)
      .filter(f => f.endsWith('.go') && !f.endsWith('_test.go'))
      .map(f => [f, readFileSync(join(dir, f), 'utf8')]);
    for (const [file, src] of sources) {
      const m = src.match(
        /(?:Forked|Copied) from:?\s+https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)(?:\/blob\/([^/\s]+)\/(\S+))?/
      );
      if (!m) continue;
      const [, owner, repo, ref = 'HEAD', path] = m;
      const where =
        relative(pro, dir) + (licenseFiles(dir).length ? '/' : `/${file}`);
      let files = licenseFiles(dir).map(f => ({
        label: relative(pro, f),
        text: readFileSync(f, 'utf8'),
      }));
      if (files.length === 0) {
        const text = await fetchText(
          `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/LICENSE`
        );
        if (!text)
          fail(`no license found for ${owner}/${repo}, copied into ${where}`);
        files = [{ label: 'LICENSE', text }];
      }
      entries.push({
        name: `github.com/${owner}/${repo}`,
        version: path
          ? `(${path}, copied into ${where})`
          : `(forked in ${where})`,
        files,
      });
      if (licenseFiles(dir).length) break;
    }
  }
  return entries;
}

// --- Fetching upstream files --------------------------------------------------

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) return null;
  return res.text();
}

// Minimal tar reader for npm tarballs.
function untar(buf) {
  const files = new Map();
  for (let off = 0; off + 512 <= buf.length; ) {
    const header = buf.subarray(off, off + 512);
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, '');
    if (!name) break;
    const prefix = header.subarray(345, 500).toString().replace(/\0.*$/s, '');
    const size = parseInt(header.subarray(124, 136).toString().trim(), 8) || 0;
    const type = String.fromCharCode(header[156]);
    const full = prefix ? `${prefix}/${name}` : name;
    if (type === '0' || type === '\0') {
      files.set(
        full,
        buf.subarray(off + 512, off + 512 + size).toString('utf8')
      );
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

async function npmFiles(pkg, version, paths) {
  const meta = await (
    await fetch(`https://registry.npmjs.org/${pkg}/${version}`)
  ).json();
  const tgz = Buffer.from(await (await fetch(meta.dist.tarball)).arrayBuffer());
  const files = untar(gunzipSync(tgz));
  return paths.map(p => {
    const text = files.get(`package/${p}`);
    if (text == null)
      fail(`${pkg}@${version}: ${p} not found in the npm tarball`);
    return { label: p, text };
  });
}

// --- mruby ------------------------------------------------------------------

async function mrubyEntries() {
  const version = read('vendorlib/go-mruby/Makefile').match(
    /^MRUBY_COMMIT\s*\?=\s*(\S+)/m
  )?.[1];
  if (!version) fail('MRUBY_COMMIT not found in vendorlib/go-mruby/Makefile');
  const raw = (repo, ref, file) =>
    fetchText(`https://raw.githubusercontent.com/${repo}/${ref}/${file}`);

  let license = null;
  for (const file of ['LICENSE', 'MITL']) {
    license = await raw('mruby/mruby', version, file);
    if (license) {
      license = { label: file, text: license };
      break;
    }
  }
  if (!license) fail(`no license file found for mruby ${version}`);
  const entries = [{ name: 'mruby', version, files: [license] }];

  // mrbgems pulled from GitHub by etc/build_config.rb (default branch, unpinned).
  const config = read('etc/build_config.rb');
  for (const m of config.matchAll(
    /^\s*conf\.gem\s+:github\s*=>\s*'([^']+)'/gm
  )) {
    const repo = m[1];
    const commit = JSON.parse(
      await fetchText(`https://api.github.com/repos/${repo}/commits/HEAD`)
    ).sha;
    let files = [];
    for (const file of ['LICENSE', 'LICENSE.txt', 'MIT-LICENSE', 'COPYING']) {
      const text = await raw(repo, commit, file);
      if (text) files.push({ label: file, text });
    }
    if (files.length === 0) {
      // Some gems keep their license only in the README.
      const readme = (await raw(repo, commit, 'README.md')) ?? '';
      const section = readme.match(
        /^##\s*License\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m
      );
      if (!section) fail(`no license found for mrbgem ${repo}`);
      files = [{ label: 'README.md, License section', text: section[1] }];
    }
    entries.push({
      name: repo.split('/')[1],
      version: `${repo}@${commit.slice(0, 7)}`,
      files,
    });
  }
  return entries;
}

// --- Admin UI assets ----------------------------------------------------------

async function adminUiEntries() {
  const bundle = read('admin/ui/assets/anycable-elements.js');
  const entries = [];
  const lit = {
    'lit-html': 'litHtmlVersions',
    'lit-element': 'litElementVersions',
    '@lit/reactive-element': 'reactiveElementVersions',
  };
  for (const [pkg, global] of Object.entries(lit)) {
    const version = bundle.match(
      new RegExp(`${global}[^;]*?\\.push\\("([^"]+)"\\)`)
    )?.[1];
    if (version) {
      entries.push({
        name: pkg,
        version,
        files: await npmFiles(pkg, version, ['LICENSE']),
      });
    }
  }
  const minireset = bundle.match(/minireset\.css v([\d.]+)/)?.[1];
  if (minireset) {
    entries.push({
      name: 'minireset.css',
      version: minireset,
      files: await npmFiles('minireset.css', minireset, ['LICENSE']),
    });
  }

  const wf = read('.github/workflows/pro-release-binaries.yml');
  const tailwind = wf.match(
    /tailwindcss\/releases\/download\/v([\d.]+)\//
  )?.[1];
  if (tailwind) {
    entries.push({
      name: 'tailwindcss',
      version: tailwind,
      files: await npmFiles('tailwindcss', tailwind, [
        'LICENSE',
        'lib/css/LICENSE',
      ]),
    });
  }
  return entries;
}

// --- Pug output ---------------------------------------------------------------

// The site renders pug with pretty: true, which re-indents every line of a
// plain text block. A JS template literal assigned with `code.license=` keeps
// the license text exactly as written (and pug escapes it as HTML).
function pugLicense(text) {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(l =>
      l
        .replace(/\s+$/, '')
        .replace(/\\/g, '\\\\')
        .replace(/`/g, '\\`')
        .replace(/\$\{/g, '\\${')
    );
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return [
    'p',
    '  -',
    '    var license = `',
    ...lines.map(l => (l ? `    ${l}` : '')),
    '    `',
    '  code.license= license.slice(1, -1)',
  ].join('\n');
}

function pugEntry({ name, version, files }) {
  const out = [`h3 ${name} ${version}`, ''];
  for (const f of files) {
    if (files.length > 1) out.push(`p ${f.label}`, '');
    out.push(pugLicense(f.text), '');
  }
  return out.join('\n');
}

const INTRO = `h1 List of Open Source Software Dependencies and Licences

p.
  This file includes acknowledgments for the third‐parties whose software has been used in permissible forms with the
  AnyCable Pro software. The information below lists the third party software and the license that applies for that software.

p.
  The licenses that apply to these third-party resources are provided below. Please be aware that when
  using AnyCable Pro, these third-party resources are under the protection of their respective license.

hr
`;

const entries = [
  ...goModules(releaseTargets()),
  ...(await copiedCodeEntries()),
  ...(await mrubyEntries()),
  ...(await adminUiEntries()),
].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

process.stdout.write(`${INTRO}\n${entries.map(pugEntry).join('\n')}`);
