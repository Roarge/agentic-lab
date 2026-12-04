// Throwaway git repositories for the inspection tests.

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const AUTHOR = { name: 'Test Author', email: 'author@example.invalid' };

function env(author: { name: string; email: string }): NodeJS.ProcessEnv {
  return {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    HOME: '/nonexistent',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: AUTHOR.name,
    GIT_COMMITTER_EMAIL: AUTHOR.email,
  };
}

export function sh(dir: string, args: string[], author = AUTHOR): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, env: env(author), encoding: 'utf8' });
}

export interface Change {
  write?: Record<string, string | Buffer>;
  remove?: string[];
  executable?: string[];
  symlink?: Record<string, string>;
  author?: { name: string; email: string };
  message?: string;
}

export function apply(dir: string, change: Change): string {
  for (const [rel, content] of Object.entries(change.write ?? {})) {
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  for (const rel of change.executable ?? []) chmodSync(path.join(dir, rel), 0o755);
  for (const [rel, target] of Object.entries(change.symlink ?? {})) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    symlinkSync(target, path.join(dir, rel));
  }
  for (const rel of change.remove ?? []) rmSync(path.join(dir, rel));
  sh(dir, ['add', '-A']);
  sh(dir, ['commit', '-q', '--allow-empty', '-m', change.message ?? 'Change'], change.author ?? AUTHOR);
  return sh(dir, ['rev-parse', 'HEAD']).trim();
}

export function makeRepo(files: Record<string, string>): { dir: string; base: string; cleanup(): void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'runner-test-'));
  sh(dir, ['init', '-q']);
  const base = apply(dir, { write: files, message: 'Initial commit' });
  return { dir, base, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
