import { execFileSync } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { skillProblems } from './install-skills.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

// AGENTS.md「検証の後始末」の機械的ガード: docs/ 配下の実行コード・生データ・肥大 JSON の追跡を防ぐ
const DOCS_JSON_MAX_BYTES = 200 * 1024;
const DOCS_FORBIDDEN_CODE_RE = /\.(?:ts|mjs|ps1|sh)$/i;
const DOCS_FORBIDDEN_RAW_RE = /\.(?:gz|cpuprofile|zip|aroundbackup)$/i;
const DESIGN_SYSTEM_ALLOWED_RE = /^docs\/around-studio-design-system\/.+\.(?:html|css)$/i;

/**
 * docs/ 配下の追跡ファイル一覧（パスとバイト数）を検証し、AGENTS.md 違反を返す。
 * @param {readonly { path: string; size?: number }[]} entries
 */
export function docsArtifactProblems(entries) {
  const problems = [];
  for (const entry of entries) {
    const label = entry.path.replaceAll('\\', '/').replace(/^\.\//, '');
    if (!label.startsWith('docs/')) continue;
    // デザインシステムの見本ページ（HTML/CSS）のみ例外として許可する
    if (DESIGN_SYSTEM_ALLOWED_RE.test(label)) continue;
    if (DOCS_FORBIDDEN_CODE_RE.test(label)) {
      problems.push(
        `${label}: AGENTS.md の検証後始末ルール違反です（docs/ 配下に実行コード .ts/.mjs/.ps1/.sh を追跡しないでください）`,
      );
      continue;
    }
    if (DOCS_FORBIDDEN_RAW_RE.test(label)) {
      problems.push(
        `${label}: AGENTS.md の検証後始末ルール違反です（docs/ 配下に禁止生データ .gz/.cpuprofile/.zip/.aroundbackup を追跡しないでください）`,
      );
      continue;
    }
    if (/\.json$/i.test(label) && typeof entry.size === 'number' && entry.size > DOCS_JSON_MAX_BYTES) {
      const kb = (entry.size / 1024).toFixed(1);
      problems.push(
        `${label}: AGENTS.md の検証後始末ルール違反です（docs/ 配下の JSON が上限 200 KB を超えています: ${kb} KB / ${entry.size} B。要約のみ残してください）`,
      );
    }
  }
  return problems;
}

async function trackedDocsProblems() {
  const output = execFileSync('git', ['ls-files', '-z', '--', 'docs'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  const files = output.split('\0').filter(Boolean);
  const entries = await Promise.all(
    files.map(async (file) => {
      if (!/\.json$/i.test(file)) return { path: file };
      try {
        const info = await stat(join(root, file));
        return { path: file, size: info.size };
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
          return { path: file };
        }
        throw error;
      }
    }),
  );
  return docsArtifactProblems(entries);
}

async function main() {
  const errors = [];
  async function check(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) {
        await check(file);
        continue;
      }
      if (!/\.(css|ts)$/.test(file)) continue;
      const source = await readFile(file, 'utf8');
      const label = relative(root, file).replaceAll('\\', '/');
      if (/[^\S\r\n]+$/m.test(source)) errors.push(`${label}: trailing whitespace`);
      if (/^src\/(?:design|editor|world|renderers|host)\//.test(label) && /\b(?:ytd|ytm|yt)-[a-z]/.test(source)) {
        errors.push(`${label}: keep YouTube selectors inside the site adapter`);
      }
      // The Chrome API boundary is an ESLint rule (scripts/browser-boundary.mjs), checked by `eslint`.
      if (!file.endsWith('.css')) continue;
      const result = await transform(source, { loader: 'css', sourcefile: label, logLevel: 'silent' });
      errors.push(...result.warnings.map((warning) => `${label}: ${warning.text}`));
    }
  }
  await check(join(root, 'src'));
  errors.push(...(await skillProblems()));
  errors.push(...(await trackedDocsProblems()));
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(
    'Source whitespace, CSS syntax, site selector, skill metadata and docs artifacts checked (browser boundary: eslint).',
  );
}

async function isDirectEntry() {
  if (!process.argv[1]) return false;
  try {
    // Windows のドライブ文字大小や WSL2/POSIX のシンボリックリンク差で直接実行判定が外れないように実体パスで比較する
    const [entry, self] = await Promise.all([realpath(process.argv[1]), realpath(fileURLToPath(import.meta.url))]);
    return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
  } catch {
    return false;
  }
}

if (await isDirectEntry()) {
  await main();
}
