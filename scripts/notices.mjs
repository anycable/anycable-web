#!/usr/bin/env node
// Prints src/notice/notices.pug: the open-source components in the AnyCable Pro
// anycable-go release binaries, each with its license text.
//
// Usage (Node 18+, Go on PATH, network access to proxy.golang.org, GitHub and npm):
//   git clone --branch v1.6.22 <anycable-go-pro repository> /tmp/pro
//   node scripts/notices.mjs /tmp/pro [--skip <file>]... > src/notice/notices.pug
// Go commands run with GOFLAGS=-mod=readonly, so the checkout's go.mod and go.sum
// stay as released. --skip leaves the attribution comment of a Pro source file
// out of the list; the run names each skipped comment on stderr.
//
// Where the list comes from:
// - Go modules: `go list -deps` of the release's main package, for every
//   GOOS/GOARCH/tags combination built by .github/workflows/pro-release-binaries.yml.
//   Modules used only by tests or tools are not compiled in, so they don't appear.
//   License files are taken from each module root and from any directory between
//   a compiled package and its module root (nested third-party code). Compiled
//   source files are scanned for notices of third parties other than the
//   module's own authors (copied code that carries its own copyright).
// - The open-source anycable-go the Pro version is built on (MIT-LICENSE).
// - Code copied into the Pro repository itself: compiled files whose comments
//   say "Forked from", "Copied from", "Inspired by", "Based on", "Adapted from"
//   or "From <URL>". Each one must be in COPIED_CODE or passed to --skip.
// - Go standard library and runtime: $GOROOT/LICENSE of the toolchain go.mod selects.
// - mruby (linked into the -mrb binaries): the version vendorlib/go-mruby/Makefile
//   builds, plus the mrbgems etc/build_config.rb adds from GitHub.
// - The admin UI files embedded with go:embed: the Lit packages bundled into
//   admin/ui/assets/anycable-elements.js, minireset.css, the Tailwind CSS build
//   (Preflight included) the release workflow generates, and icon sets whose
//   upstream drawings appear verbatim in the UI files.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const [pro, ...flags] = process.argv.slice(2);
const skipped = new Set();
for (let i = 0; i < flags.length; i += 2) {
  if (flags[i] !== '--skip' || !flags[i + 1]) {
    console.error(`notices: unknown argument ${flags[i]}`);
    process.exit(1);
  }
  skipped.add(flags[i + 1]);
}
if (!pro || !existsSync(join(pro, 'go.mod'))) {
  console.error(
    'usage: node scripts/notices.mjs <anycable-go-pro checkout> [--skip <file>]...'
  );
  process.exit(1);
}
if (typeof fetch !== 'function') {
  console.error('notices: needs Node 18 or later (global fetch)');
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
    env: { ...process.env, GOFLAGS: '-mod=readonly', ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

const LICENSE_FILE =
  /^(licen[cs]e|copying|notice|copyright|unlicense)([-._].*)?$/i;

// --- Network ------------------------------------------------------------------

async function request(url, init = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, init);
    } catch (err) {
      if (attempt >= 4) throw err;
    }
  }
}

async function fetchText(url) {
  const res = await request(url);
  return res.ok ? res.text() : null;
}

async function fetchBuffer(url) {
  const res = await request(url);
  if (!res.ok) fail(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const checkedUrls = new Map();
async function resolves(url) {
  if (!checkedUrls.has(url)) {
    let res = await request(url, { method: 'HEAD' });
    if (!res.ok) res = await request(url);
    checkedUrls.set(url, res.ok);
  }
  return checkedUrls.get(url);
}

async function checkUrl(url) {
  if (!(await resolves(url))) fail(`source URL does not resolve: ${url}`);
  return url;
}

const github = (repo, ref, file) =>
  fetchText(`https://raw.githubusercontent.com/${repo}/${ref}/${file}`);

const proVersion = read('version/version.go').match(/version = "([^"]+)"/)?.[1];
if (!proVersion) fail('version not found in version/version.go');

// The release date, from the open-source changelog in the Pro tree. The
// mrbgems the build takes from a default branch, and the repositories whose
// LICENSE a notice names without a pinned revision, are read at the branch's
// last commit on that day. Code copied into the Pro tree is pinned in
// COPIED_CODE.
const releaseDate = read('CHANGELOG.md').match(
  new RegExp(
    `^## ${proVersion.replace(/\./g, '\\.')} \\((\\d{4}-\\d{2}-\\d{2})\\)`,
    'm'
  )
)?.[1];
if (!releaseDate) fail(`no ${proVersion} release date in CHANGELOG.md`);

async function commitAtRelease(repo) {
  const json = await fetchText(
    `https://api.github.com/repos/${repo}/commits?until=${releaseDate}T23:59:59Z&per_page=1`
  );
  const sha = json && JSON.parse(json)[0]?.sha;
  if (!sha) fail(`no commit of ${repo} on or before ${releaseDate}`);
  return sha;
}

// Minimal tar reader (npm and GitHub tarballs). Returns path -> text, with the
// archive's top-level directory removed.
function untar(buf) {
  const files = new Map();
  let longName = null;
  for (let off = 0; off + 512 <= buf.length; ) {
    const header = buf.subarray(off, off + 512);
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, '');
    if (!name) break;
    const prefix = header.subarray(345, 500).toString().replace(/\0.*$/s, '');
    const size = parseInt(header.subarray(124, 136).toString().trim(), 8) || 0;
    const type = String.fromCharCode(header[156]);
    const body = buf.subarray(off + 512, off + 512 + size);
    if (type === 'x') {
      longName =
        body.toString('utf8').match(/\d+ path=([^\n]*)\n/)?.[1] ?? null;
    } else {
      if (type === '0' || type === '\0') {
        const full = longName ?? (prefix ? `${prefix}/${name}` : name);
        files.set(full.split('/').slice(1).join('/'), body.toString('utf8'));
      }
      longName = null;
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const tarball = async url => untar(gunzipSync(await fetchBuffer(url)));

// --- Notices inside source files ------------------------------------------------

const COPYRIGHT =
  /^[\s/*#;!-]*Copyright\b\s*(?:\(c\)|©)?\s*(?:(\d{4}[\d\s,\-–]*),?\s*)?(.*)$/i;
const ATTRIBUTION =
  /\b(based on|adapted from|copied from|originates from|derived from|ported from|taken from)\b/i;
// A comment line holding only a link to where the code comes from.
const SOURCE_URL = /^[\s/*#]*https?:\/\/\S+\s*$/;
const LICENSE_WORD = /licen[cs]e|copyright|\bMIT\b|\bBSD\b|\bApache\b/i;
const PREPROCESSOR =
  /^#\s*(include|define|if|ifdef|ifndef|else|elif|endif|undef|pragma|error)\b/;

const normHolder = h =>
  h
    .replace(/^\+\s*/, '')
    .replace(/all rights reserved.*$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(inc|llc|ltd|the|by)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function holdersIn(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(COPYRIGHT);
    // A real copyright line names a year, uses (c), or is a capitalized
    // "Copyright The OpenTelemetry Authors"; this skips prose such as
    // "COPYRIGHT HOLDERS BE LIABLE".
    const named =
      /^[\s/*#]*Copyright (The )?[A-Z][\w.-]*( [A-Z][\w.-]*)*\.?$/.test(
        line.trimEnd()
      );
    if (m && (m[1] || /\(c\)|©/i.test(line) || named) && m[2]) {
      const h = normHolder(m[2]);
      if (h) out.push(h);
    }
  }
  return out;
}

// Comment blocks: runs of // or # lines, and /* ... */ blocks.
function commentBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  const isHash = s => s.startsWith('#') && !PREPROCESSOR.test(s);
  for (let i = 0; i < lines.length; ) {
    const s = lines[i].trim();
    if (s.startsWith('//') || isHash(s)) {
      const marker = s.startsWith('//') ? '//' : '#';
      let j = i;
      while (j < lines.length && lines[j].trim().startsWith(marker)) j++;
      blocks.push(lines.slice(i, j));
      i = j;
    } else if (s.includes('/*')) {
      let j = i;
      while (j < lines.length && !lines[j].includes('*/')) j++;
      blocks.push(lines.slice(i, j + 1));
      i = j + 1;
    } else i++;
  }
  return blocks;
}

const isOwn = (holder, own) =>
  [...own].some(o => holder.includes(o) || o.includes(holder));

// Paragraphs of a comment block are separated by lines with no text.
const blank = line => !line.replace(/[\s/*#]/g, '');

// Drops the paragraphs after the notice that are ordinary documentation,
// such as a doc comment sharing the comment block with a license header.
const LEGAL =
  /licen[cs]e|copyright|warrant|liab|permission|redistribut|rights reserved|\bMIT\b|\bBSD\b|apache/i;
function trimTrailingProse(lines) {
  let cut = lines.length;
  for (let k = lines.length - 1; k >= 0; ) {
    while (k >= 0 && blank(lines[k])) k--;
    if (k < 0) break;
    let a = k;
    while (a > 0 && !blank(lines[a - 1])) a--;
    if (lines.slice(a, k + 1).some(l => LEGAL.test(l))) break;
    cut = a;
    k = a - 1;
  }
  if (cut === lines.length) return lines;
  while (cut > 0 && blank(lines[cut - 1])) cut--;
  return lines.slice(0, cut);
}

// Finds notices of third parties in the given [path, text] sources: a
// copyright line of a holder other than the component's own (those named in
// its license files, or on at least half of its files), or a line saying the
// code is based on or copied from elsewhere, in a paragraph with license
// wording. Each notice is the comment text from the paragraph where it starts
// to the end of the comment, verbatim; identical notices are listed once.
function sourceNotices(sources, licenseTexts) {
  const own = new Set(licenseTexts.flatMap(holdersIn));
  const counts = new Map();
  for (const [, t] of sources) {
    for (const h of new Set(holdersIn(t)))
      counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  // With fewer than 3 files, the share of files says little, unless the
  // license files name no holder at all (an Apache-2.0 LICENSE, for one).
  if (sources.length >= 3 || own.size === 0) {
    for (const [h, n] of counts) if (n * 2 >= sources.length) own.add(h);
  }

  const notices = new Map(); // text -> paths
  const add = (lines, path) => {
    // Comment delimiters alone on the first or last line carry no text.
    lines = [...lines];
    while (lines.length && /^\s*\/\*+\s*$/.test(lines[0])) lines.shift();
    while (lines.length && /^\s*\*+\/\s*$/.test(lines[lines.length - 1]))
      lines.pop();
    const text = lines.join('\n');
    if (!notices.has(text)) notices.set(text, new Set());
    notices.get(text).add(path);
  };
  for (const [path, text] of sources) {
    for (const block of commentBlocks(text)) {
      for (let i = 0; i < block.length; i++) {
        const foreign = holdersIn(block[i]).some(h => !isOwn(h, own));
        let attributed = false;
        if (ATTRIBUTION.test(block[i])) {
          let a = i;
          let b = i;
          while (a > 0 && !blank(block[a - 1])) a--;
          while (b < block.length - 1 && !blank(block[b + 1])) b++;
          attributed = LICENSE_WORD.test(block.slice(a, b + 1).join('\n'));
        }
        if (foreign || attributed) {
          // From the start of this paragraph, or of an earlier one that says
          // where the code comes from.
          const paragraphStart = j => {
            while (j > 0 && !blank(block[j - 1])) j--;
            return j;
          };
          let start = paragraphStart(i);
          for (;;) {
            let end = start - 1;
            while (end >= 0 && blank(block[end])) end--;
            if (end < 0) break;
            const prev = block.slice(paragraphStart(end), end + 1);
            const says =
              prev.some(l => ATTRIBUTION.test(l)) ||
              prev.every(l => SOURCE_URL.test(l));
            if (!says) break;
            start = paragraphStart(end);
          }
          add(trimTrailingProse(block.slice(start)), path);
          break;
        }
      }
      // "See Copyright Notice in mruby.h": the notice lives in another file.
      const ref = block.join('\n').match(/See Copyright Notice in (\S+)/i)?.[1];
      const target = ref && sources.find(([p]) => p.endsWith(`/${ref}`));
      if (target) add(commentBlocks(target[1])[0], target[0]);
    }
  }
  return [...notices].map(([text, paths]) => ({
    label: [...paths].sort().join(', '),
    text,
  }));
}

// Notices that name a license without its text and without a link to the
// code they refer to: the repository and revision the license text is taken
// from. FiniteStateEntropy's LICENSE is unchanged since 2013 (pinned to its
// last commit of 2018, when klauspost/compress added fse); the zstd commit is
// the one klauspost/compress links to in zstd/fse_predefined.go.
const NOTICE_LICENSES = [
  [
    /Based on work Copyright \(c\) 2013, Yann Collet, released under BSD License/,
    'Cyan4973/FiniteStateEntropy',
    'ae3d4b1bbba44345f3b6a66d64fca5bc11178d8d',
  ],
  [
    /Based on work by Yann Collet, released under BSD License/,
    'facebook/zstd',
    'ededcfca57366461021c922720878c81a5854a0a',
  ],
];

// A notice that names a license without its text: add the LICENSE of the
// repository it names (at the release date) or of the one NOTICE_LICENSES
// gives for it.
async function withUpstreamLicenses(notices) {
  const out = [];
  for (const n of notices) {
    out.push(n);
    const hasText =
      /Permission is hereby granted|Redistribution and use|Licensed under/i.test(
        n.text
      );
    if (hasText || !/\bMIT\b|\bBSD\b|Apache/i.test(n.text)) continue;
    let [, repo, commit] =
      NOTICE_LICENSES.find(([re]) => re.test(n.text)) ?? [];
    if (!repo) {
      repo = n.text.match(/github\.com\/([\w.-]+\/[\w.-]+?)(?=[/\s]|$)/)?.[1];
      // Such as "found in the Go distribution": that text is listed already.
      if (!repo) continue;
      commit = await commitAtRelease(repo);
    }
    const text = await github(repo, commit, 'LICENSE');
    if (!text) fail(`no LICENSE in ${repo}@${commit}`);
    out.push({
      label: `LICENSE of github.com/${repo} at ${commit.slice(
        0,
        7
      )}, the license named in ${n.label}`,
      text,
    });
  }
  return out;
}

// --- Release build matrix -----------------------------------------------------

function releaseTargets() {
  const wf = read('.github/workflows/pro-release-binaries.yml');
  const suffixes = [
    ...(wf.match(/suffix:\s*\n((?:\s*-\s*\S+\s*\n)+)/)?.[1] ?? '').matchAll(
      /-\s*(\S+)/g
    ),
  ].map(m => m[1]);
  const targets = new Map();
  for (const m of wf.matchAll(
    /GOOS=(\S+) GOARCH=(\$\{\{[^}]*\}\}|\S+) go build( -tags (\S+))?[^\n]* (\S+\.go)\s*$/gm
  )) {
    const [, goos, goarch, , tags = '', main] = m;
    const arches = goarch.includes('matrix.suffix') ? suffixes : [goarch];
    for (const arch of arches) {
      targets.set(`${goos}/${arch}/${tags}`, {
        goos,
        goarch: arch,
        tags,
        main: `./${dirname(main)}`,
      });
    }
  }
  // linux/amd64, linux/arm64 and darwin/arm64, plus the mrb builds for
  // linux/amd64 and darwin/arm64.
  if (targets.size < 5) {
    fail(
      `expected 5 release targets, found ${targets.size}: ${[
        ...targets.keys(),
      ].join(' ')}`
    );
  }
  return [...targets.values()];
}

// --- Go modules -----------------------------------------------------------------

function licenseFiles(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => LICENSE_FILE.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map(f => join(dir, f));
}

// Repository URL at the exact version of a Go module.
async function goModuleSource(path, version) {
  let prefix;
  let repo;
  if (path.startsWith('github.com/')) {
    prefix = path.split('/').slice(0, 3).join('/');
    repo = `https://${prefix}`;
  } else {
    const html = (await fetchText(`https://${path}?go-get=1`)) ?? '';
    for (const m of html.matchAll(
      /<meta\s+name="go-import"\s+content="(\S+)\s+git\s+(\S+)"/g
    )) {
      if (path === m[1] || path.startsWith(`${m[1]}/`)) [, prefix, repo] = m;
    }
    if (!repo) fail(`no go-import meta tag for ${path}`);
  }
  // go.googlesource.com repositories are mirrored on github.com/golang.
  repo = repo
    .replace(/\.git$/, '')
    .replace(
      /^https:\/\/go\.googlesource\.com\//,
      'https://github.com/golang/'
    );
  const subdir = path.slice(prefix.length + 1).replace(/(^|\/)v\d+$/, '');
  const pseudo = version.match(/-(?:0\.)?\d{14}-([0-9a-f]{12})$/);
  const ref = pseudo
    ? pseudo[1]
    : `${subdir ? `${subdir}/` : ''}${version.replace(/\+incompatible$/, '')}`;
  // A major version can live in a vN directory of the repository
  // (github.com/nats-io/jwt/v2 is in v2/) or at its root.
  let dir = subdir;
  const major = path.match(/\/(v\d+)$/)?.[1];
  if (major && repo.startsWith('https://github.com/')) {
    const candidate = `${subdir ? `${subdir}/` : ''}${major}`;
    const gomod = await github(
      repo.slice('https://github.com/'.length),
      ref,
      `${candidate}/go.mod`
    );
    if (gomod?.match(/^module\s+(\S+)/m)?.[1] === path) dir = candidate;
  }
  return checkUrl(`${repo}/tree/${ref}${dir ? `/${dir}` : ''}`);
}

// Compiled files of the main module, relative to the Pro tree.
const mainSources = new Set();

// A vendored copy is unmodified if it has the same files with the same
// contents as the upstream commit of its pseudo-version.
async function sameAsUpstream(path, version, dir) {
  const commit = version.match(/-([0-9a-f]{12})$/)?.[1];
  if (!path.startsWith('github.com/') || !commit) return false;
  const repo = path.split('/').slice(1, 3).join('/');
  const upstream = await tarball(
    `https://codeload.github.com/${repo}/tar.gz/${commit}`
  );
  const local = [];
  const walk = d => {
    for (const f of readdirSync(d)) {
      const full = join(d, f);
      if (statSync(full).isDirectory()) walk(full);
      else local.push(relative(dir, full));
    }
  };
  walk(dir);
  return (
    local.length === upstream.size &&
    local.every(f => upstream.get(f) === readFileSync(join(dir, f), 'utf8'))
  );
}

async function goModules(targets) {
  const mainModule = go(['list', '-m']).trim();
  const modules = new Map();
  const fmt = [
    '{{.Dir}}',
    '{{with .Module}}{{.Path}}\t{{.Version}}\t{{.Dir}}\t{{with .Replace}}{{.Path}}{{end}}{{end}}',
    '{{join .GoFiles ","}},{{join .CgoFiles ","}},{{join .CFiles ","}},{{join .HFiles ","}},{{join .SFiles ","}}',
  ].join('\t');
  for (const t of targets) {
    const env = {
      GOOS: t.goos,
      GOARCH: t.goarch,
      CGO_ENABLED: t.tags.split(',').includes('mrb') ? '1' : '0',
    };
    const args = ['list', '-deps', '-f', fmt];
    if (t.tags) args.push('-tags', t.tags);
    args.push(t.main);
    for (const line of go(args, env).trim().split('\n')) {
      const [pkgDir, path, version, modDir, replace, srcFiles] =
        line.split('\t');
      if (path === mainModule) {
        for (const f of srcFiles.split(',')) {
          if (f) mainSources.add(relative(pro, join(pkgDir, f)));
        }
      }
      if (!path || path === mainModule) continue;
      const key = `${path}@${version}`;
      if (!modules.has(key)) {
        modules.set(key, {
          path,
          version,
          modDir,
          replace,
          files: new Set(),
          sources: new Set(),
        });
      }
      const mod = modules.get(key);
      for (const f of srcFiles.split(',')) {
        if (f) mod.sources.add(join(pkgDir, f));
      }
      for (let d = pkgDir; ; d = dirname(d)) {
        licenseFiles(d).forEach(f => mod.files.add(f));
        if (d === modDir || d === dirname(d) || !d.startsWith(modDir)) break;
      }
    }
  }

  const entries = [];
  for (const m of modules.values()) {
    const files = [...m.files].sort((a, b) => {
      const da = relative(m.modDir, a).split('/').length;
      const db = relative(m.modDir, b).split('/').length;
      return da - db || a.localeCompare(b);
    });
    if (files.length === 0)
      fail(`no license file found for ${m.path}@${m.version}`);
    const licenses = files.map(f => ({
      label: relative(m.modDir, f),
      text: readFileSync(f, 'utf8'),
    }));
    const sources = [...m.sources]
      .sort()
      .map(f => [relative(m.modDir, f), readFileSync(f, 'utf8')]);
    const vendored = m.replace?.startsWith('./');
    entries.push({
      name: m.path,
      version: vendored
        ? `${m.version} (vendored copy in ${m.replace})`
        : m.version,
      source: await goModuleSource(m.path, m.version),
      unmodified: vendored
        ? await sameAsUpstream(m.path, m.version, m.modDir)
        : !m.replace,
      files: licenses,
      notices: await withUpstreamLicenses(
        sourceNotices(
          sources,
          licenses.map(l => l.text)
        )
      ),
    });
  }

  // The release builds with the toolchain go.mod selects.
  const goMod = read('go.mod');
  const goVersion =
    goMod.match(/^toolchain\s+(\S+)/m)?.[1] ??
    `go${goMod.match(/^go\s+(\S+)/m)[1]}`;
  const goroot = go(['env', 'GOROOT']).trim();
  entries.push({
    name: 'Go standard library and runtime',
    version: goVersion,
    source: await checkUrl(`https://github.com/golang/go/tree/${goVersion}`),
    files: [
      { label: 'LICENSE', text: readFileSync(join(goroot, 'LICENSE'), 'utf8') },
    ],
  });
  return entries;
}

// --- The open-source AnyCable server (Go module github.com/anycable/anycable-go) ---

async function anycableEntry() {
  return {
    name: 'github.com/anycable/anycable',
    version: `v${proVersion} (the open-source AnyCable server that AnyCable Pro is built on)`,
    source: await checkUrl(
      `https://github.com/anycable/anycable/tree/v${proVersion}`
    ),
    files: [{ label: 'MIT-LICENSE', text: read('MIT-LICENSE') }],
  };
}

// --- Third-party code copied into the Pro repository -----------------------------

// A comment line, at the start of the comment, saying where code comes from.
const COPIED_FROM =
  /^\s*(?:\/\/|\/\*+|\*)?\s*(Forked from|Copied from|Inspired by|Based on|Adapted from|From):?\s+\S/;

// Every such comment in the compiled Pro files, with what the list does
// about it: an entry (license file next to the code, or upstream LICENSE at
// a pinned revision), or the reason it needs none. A comment that isn't
// here stops the run.
const COPIED_CODE = {
  'netpoll/netpoll.go': {
    says: /Forked from: https:\/\/github\.com\/mailru\/easygo/,
    name: 'github.com/mailru/easygo',
    version: '(netpoll package, forked in netpoll/)',
    // The repository's last commit (June 2019).
    source:
      'https://github.com/mailru/easygo/tree/3c14a0dc985f4cd7899588176a176809055d2b3b/netpoll',
    license: { local: 'netpoll/LICENSE' },
  },
  'utils/gopool.go': {
    says: /Copied from https:\/\/github\.com\/gobwas\/ws-examples\/blob\/master\/src\/gopool\/pool\.go/,
    name: 'github.com/gobwas/ws-examples',
    version: '(src/gopool/pool.go, copied into utils/gopool.go)',
    // The repository's last commit (June 2019).
    source:
      'https://github.com/gobwas/ws-examples/blob/a9e8908d9484934bc5a34cac46ece200b8a0fcd0/src/gopool/pool.go',
    license: {
      repo: 'gobwas/ws-examples',
      ref: 'a9e8908d9484934bc5a34cac46ece200b8a0fcd0',
    },
  },
  'utils/queue.go': {
    says: /Inspired by Centrifugo/,
    name: 'github.com/centrifugal/centrifuge',
    // utils/queue.go was adapted from internal/queue/queue.go as of v0.34.4,
    // the last release before the code was copied (March 2025).
    version: 'v0.34.4 (internal/queue/queue.go, adapted in utils/queue.go)',
    source:
      'https://github.com/centrifugal/centrifuge/blob/v0.34.4/internal/queue/queue.go',
    license: { repo: 'centrifugal/centrifuge', ref: 'v0.34.4' },
    // The comment also credits the code Centrifugo's queue is based on.
    showComment: true,
  },
  'utils/priority_queue.go': {
    says: /Based on https:\/\/pkg\.go\.dev\/container\/heap/,
    covered: 'the container/heap example of the Go documentation (Go license)',
  },
  'graphql/config.go': {
    says: /From https:\/\/github\.com\/apollographql\/subscriptions-transport-ws\//,
    covered: 'the name of a protocol, nothing copied',
  },
};

async function copiedCodeEntries() {
  const entries = [];
  const seen = new Set();
  const unknown = [];
  for (const file of [...mainSources].sort()) {
    const lines = read(file).split('\n');
    lines.forEach((line, i) => {
      if (!COPIED_FROM.test(line)) return;
      const where = `${file}:${i + 1}`;
      if (skipped.has(file)) {
        console.error(`notices: skipped ${where}: ${line.trim()}`);
      } else if (COPIED_CODE[file]?.says.test(line)) {
        seen.add(file);
      } else {
        unknown.push(`${where}: ${line.trim()}`);
      }
    });
  }
  if (unknown.length) {
    fail(
      `add these to COPIED_CODE (or --skip them):\n  ${unknown.join('\n  ')}`
    );
  }
  for (const [file, c] of Object.entries(COPIED_CODE)) {
    if (!seen.has(file)) fail(`COPIED_CODE: ${file} no longer says ${c.says}`);
    if (c.covered) continue;
    let text;
    let label = 'LICENSE';
    if (c.license.local) {
      text = read(c.license.local);
      label = c.license.local;
    } else {
      text = await github(c.license.repo, c.license.ref, 'LICENSE');
      if (!text) fail(`no LICENSE in ${c.license.repo}@${c.license.ref}`);
    }
    const comment = read(file)
      .split('\n')
      .filter(l => c.says.test(l))
      .map(l => l.trim());
    entries.push({
      name: c.name,
      version: c.version,
      source: await checkUrl(c.source),
      files: [{ label, text }],
      notices: c.showComment ? [{ label: file, text: comment.join('\n') }] : [],
    });
  }
  return entries;
}

// --- npm packages -------------------------------------------------------------------

async function npmPackage(pkg, version, paths) {
  const meta = JSON.parse(
    await fetchText(`https://registry.npmjs.org/${pkg}/${version}`)
  );
  const files = await tarball(meta.dist.tarball);
  const repo = (meta.repository?.url ?? '')
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/^git:\/\//, 'https://');
  // The repository at the published commit or tag, else the npm tarball.
  let source = meta.dist.tarball;
  if (repo.startsWith('https://github.com/')) {
    const dir = meta.repository.directory
      ? `/${meta.repository.directory}`
      : '';
    for (const ref of [meta.gitHead, `v${version}`, version]) {
      if (ref && (await resolves(`${repo}/tree/${ref}${dir}`))) {
        source = `${repo}/tree/${ref}${dir}`;
        break;
      }
    }
  }
  return {
    source: await checkUrl(source),
    files: paths.map(p => {
      const text = files.get(p);
      if (text == null)
        fail(`${pkg}@${version}: ${p} not found in the npm tarball`);
      return { label: p, text };
    }),
  };
}

// --- mruby --------------------------------------------------------------------------

const inDirs = (files, dirs) =>
  [...files].filter(
    ([p]) => dirs.some(d => p.startsWith(`${d}/`)) && /\.(c|h|rb|y)$/.test(p)
  );

// mruby files based on reference code whose notice mruby dropped: the
// notice from the authors' reference source (checked by hash).
const MRUBY_REFERENCE_NOTICES = [
  {
    file: 'mrbgems/mruby-random/src/mt19937ar.c',
    says: /mt19937ar\.c - MT Random functions/,
    url: 'https://www.math.sci.hiroshima-u.ac.jp/m-mat/MT/MT2002/CODES/mt19937ar.c',
    sha256: '9e446d09e048cadd63d0a39eaa2bdcbd4c8938dfb1848320d33d4c81df59bcf7',
    label:
      "mrbgems/mruby-random/src/mt19937ar.c, MT19937 reference code; notice from the authors' mt19937ar.c at https://www.math.sci.hiroshima-u.ac.jp/m-mat/MT/MT2002/CODES/mt19937ar.c",
  },
];

async function mrubyEntries() {
  const version = read('vendorlib/go-mruby/Makefile').match(
    /^MRUBY_COMMIT\s*\?=\s*(\S+)/m
  )?.[1];
  if (!version) fail('MRUBY_COMMIT not found in vendorlib/go-mruby/Makefile');

  const tree = await tarball(
    `https://codeload.github.com/mruby/mruby/tar.gz/${version}`
  );
  const license = ['LICENSE', 'MITL']
    .map(label => ({ label, text: tree.get(label) }))
    .find(l => l.text);
  if (!license) fail(`no license file found for mruby ${version}`);

  // libmruby.a: the core, plus the gems of the gemboxes etc/build_config.rb
  // uses (command-line tools excluded).
  const config = read('etc/build_config.rb');
  const dirs = ['src', 'include', 'mrblib'];
  for (const box of config.matchAll(/^\s*conf\.gembox\s+'([^']+)'/gm)) {
    const gembox = tree.get(`mrbgems/${box[1]}.gembox`) ?? '';
    for (const g of gembox.matchAll(
      /^\s*conf\.gem\s+:core\s*=>\s*"([^"]+)"/gm
    )) {
      if (g[1].startsWith('mruby-bin-')) continue;
      for (const sub of ['src', 'core', 'include', 'mrblib']) {
        dirs.push(`mrbgems/${g[1]}/${sub}`);
      }
    }
  }
  const compiled = inDirs(tree, dirs);
  const notices = sourceNotices(compiled, [license.text]);
  for (const r of MRUBY_REFERENCE_NOTICES) {
    if (!compiled.some(([p, t]) => p === r.file && r.says.test(t))) {
      fail(`mruby ${version}: ${r.file} not compiled or changed`);
    }
    const res = await request(r.url);
    const body = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    if (!body || createHash('sha256').update(body).digest('hex') !== r.sha256) {
      fail(`${r.url} is missing or changed`);
    }
    const header = commentBlocks(body.toString('latin1'))[0];
    notices.push({ label: r.label, text: header.slice(1, -1).join('\n') });
  }
  const entries = [
    {
      name: 'mruby',
      version,
      source: await checkUrl(`https://github.com/mruby/mruby/tree/${version}`),
      files: [license],
      notices,
    },
  ];

  // mrbgems pulled from GitHub by etc/build_config.rb: the default branch,
  // as of the release date.
  for (const m of config.matchAll(
    /^\s*conf\.gem\s+:github\s*=>\s*'([^']+)'/gm
  )) {
    const repo = m[1];
    const commit = await commitAtRelease(repo);
    const gem = await tarball(
      `https://codeload.github.com/${repo}/tar.gz/${commit}`
    );
    let files = ['LICENSE', 'LICENSE.txt', 'MIT-LICENSE', 'COPYING']
      .map(label => ({ label, text: gem.get(label) }))
      .filter(f => f.text);
    if (files.length === 0) {
      // Some gems keep their license only in the README.
      const section = (gem.get('README.md') ?? '').match(
        /^##\s*License\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m
      );
      if (!section) fail(`no license found for mrbgem ${repo}`);
      files = [
        {
          label: 'README.md, License section (the gem has no LICENSE file)',
          text: section[1],
        },
      ];
    }
    entries.push({
      name: repo.split('/')[1],
      version: `${repo}@${commit.slice(0, 7)}`,
      source: await checkUrl(`https://github.com/${repo}/tree/${commit}`),
      files,
      notices: sourceNotices(
        inDirs(gem, ['src', 'include', 'mrblib']),
        files.map(f => f.text)
      ),
    });
  }
  return entries;
}

// --- Admin UI assets ------------------------------------------------------------------

// Icon sets whose drawings were copied into the admin UI. The run stops
// unless the upstream drawing of every icon named here appears verbatim in
// the UI files.
const ICON_SETS = [
  {
    name: 'Heroicons',
    // The drawings are identical in v2.1.0 through v2.2.0.
    version: 'v2.1.0 to v2.2.0, 24px outline',
    repo: 'tailwindlabs/heroicons',
    ref: 'v2.2.0',
    icons: ['book-open', 'funnel', 'backspace'].map(
      i => `optimized/24/outline/${i}.svg`
    ),
    // The copyright line changed within those versions.
    licenses: [
      ['v2.2.0', 'LICENSE'],
      ['v2.1.0', 'LICENSE'],
    ],
  },
  {
    name: 'Lucide',
    // The markup matches Lucide from this revision until May 2025.
    version: 'revision f620c85 (April 2023), drawings from Feather',
    repo: 'lucide-icons/lucide',
    ref: 'f620c85e3b8ecb7c9089de19df7e7b7ff3863efd',
    icons: ['maximize-2', 'minimize-2'].map(i => `icons/${i}.svg`),
    licenses: [['f620c85e3b8ecb7c9089de19df7e7b7ff3863efd', 'LICENSE']],
    // Lucide's license names Feather (MIT) for the portions drawn there; these
    // two icons have the same drawings in Feather.
    extra: [
      ['feathericons/feather', 'v4.29.2', 'LICENSE', 'Feather v4.29.2 LICENSE'],
    ],
  },
];

async function iconEntries(uiText) {
  const flat = uiText.replace(/\s+/g, ' ');
  const entries = [];
  for (const set of ICON_SETS) {
    const found = [];
    for (const icon of set.icons) {
      const svg = await github(set.repo, set.ref, icon);
      if (!svg) fail(`${set.repo}@${set.ref}: ${icon} not found`);
      const shapes = [
        ...svg.matchAll(/<(path|polyline|line)\s([^>]*?)\s*\/?>/g),
      ].map(m => `<${m[1]} ${m[2].replace(/\s+/g, ' ').trim()}`);
      if (shapes.length && shapes.every(s => flat.includes(s))) {
        found.push(
          icon
            .split('/')
            .pop()
            .replace(/\.svg$/, '')
        );
      }
    }
    if (found.length < set.icons.length) {
      fail(`${set.name}: only [${found.join(', ')}] match the admin UI`);
    }
    const files = [];
    for (const [ref, path] of set.licenses) {
      const text = await github(set.repo, ref, path);
      if (!text) fail(`${set.repo}@${ref}: ${path} not found`);
      files.push({
        label: set.licenses.length > 1 ? `${path} at ${ref}` : path,
        text,
      });
    }
    for (const [repo, ref, path, label] of set.extra ?? []) {
      const text = await github(repo, ref, path);
      if (!text) fail(`${repo}@${ref}: ${path} not found`);
      files.push({ label, text });
    }
    entries.push({
      name: set.name,
      version: `${set.version}; icons: ${found.join(', ')}`,
      source: await checkUrl(`https://github.com/${set.repo}/tree/${set.ref}`),
      files,
    });
  }
  return entries;
}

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
    if (!version) fail(`${pkg} version not found in the admin UI bundle`);
    entries.push({
      name: pkg,
      version,
      ...(await npmPackage(pkg, version, ['LICENSE'])),
    });
  }
  const minireset = bundle.match(/minireset\.css v([\d.]+)/)?.[1];
  if (!minireset)
    fail('minireset.css version not found in the admin UI bundle');
  entries.push({
    name: 'minireset.css',
    version: minireset,
    ...(await npmPackage('minireset.css', minireset, ['LICENSE'])),
  });

  const wf = read('.github/workflows/pro-release-binaries.yml');
  const tailwind = wf.match(
    /tailwindcss\/releases\/download\/v([\d.]+)\//
  )?.[1];
  if (!tailwind) fail('Tailwind CSS version not found in the release workflow');
  entries.push({
    name: 'tailwindcss',
    version: tailwind,
    ...(await npmPackage('tailwindcss', tailwind, [
      'LICENSE',
      'lib/css/LICENSE',
    ])),
  });

  const ui = readdirSync(join(pro, 'admin/ui'))
    .filter(f => f.endsWith('.html'))
    .map(f => read(`admin/ui/${f}`))
    .concat(bundle)
    .join('\n');
  entries.push(...(await iconEntries(ui)));
  return entries;
}

// --- Pug output -----------------------------------------------------------------------

// The site renders pug with pretty: true, which re-indents every line of a
// plain text block. A JS template literal assigned with `code.license=` keeps
// the text exactly as written (and pug escapes it as HTML).
function pugText(text) {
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

const pugAttr = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const pugInline = s => s.replace(/([#!])([{[])/g, '\\$1$2');

function pugEntry({ name, version, source, unmodified, files, notices = [] }) {
  const out = [`h3 ${pugInline(`${name} ${version}`)}`, ''];
  out.push(
    `p Source: #[a(href="${pugAttr(source)}") ${pugInline(source)}]${
      unmodified ? ' (unmodified)' : ''
    }`,
    ''
  );
  for (const f of files) {
    if (files.length > 1 || !LICENSE_FILE.test(f.label)) {
      out.push(`p ${pugInline(f.label)}`, '');
    }
    out.push(pugText(f.text), '');
  }
  if (notices.length) {
    out.push('p Notices in source files:', '');
    for (const n of notices)
      out.push(`p ${pugInline(n.label)}`, '', pugText(n.text), '');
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

p.
  This list covers the anycable-go binaries of AnyCable Pro v${proVersion} and was generated from that release;
  the packages in the Docker base images and the anycable-thruster binaries are not covered by it.

hr
`;

const entries = [
  ...(await goModules(releaseTargets())),
  await anycableEntry(),
  ...(await copiedCodeEntries()),
  ...(await mrubyEntries()),
  ...(await adminUiEntries()),
].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));

process.stdout.write(`${INTRO}\n${entries.map(pugEntry).join('\n')}`);
