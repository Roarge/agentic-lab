// The identity of what decides: a SHA-256 over the service's own compiled
// files, its package.json, which pins the exact version of each package it
// names, the schema files it reads, and the version of node it runs on. It is
// computed once at start. The answers of /gate/rules and /gate/combine carry
// it, beside the policy's own hash, so that a caller that keeps an earlier
// answer can tell when a service built from other code or schemas could
// decide otherwise. It does not read the installed packages, nor the
// repository's root lockfile, which alone pins what those packages depend on
// in turn, so a rebuild in which only such a package changed gives the same
// hash.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { SCHEMA_FILES } from './schemas.js';

/** Every regular file under dir, by its path relative to dir with / between the parts, in a fixed order. */
function filesUnder(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesUnder(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

const digest = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The hash over the files given. Each file is entered with its name and the
 * hash of its bytes, so that the same bytes under another name give another
 * hash. A code directory without files is refused.
 */
export function serviceSha256(codeDir: string, packageJson: string, schemaFiles: readonly string[]): string {
  const code = filesUnder(codeDir);
  if (code.length === 0) throw new Error('the service has no compiled files to hash');
  const lines = [`node\u0000${process.version}`];
  for (const rel of code) lines.push(`code/${rel}\u0000${digest(readFileSync(path.join(codeDir, rel)))}`);
  lines.push(`package.json\u0000${digest(readFileSync(packageJson))}`);
  for (const file of [...schemaFiles].sort()) lines.push(`schemas/${path.basename(file)}\u0000${digest(readFileSync(file))}`);
  return digest(lines.join('\n'));
}

/** The hash of a service whose compiled files are in codeDir (dist/src), with its package.json two levels up, and its schema directory. */
export function serviceShaFor(codeDir: string, schemaDir: string): string {
  const schemaFiles = ['policy.schema.json', ...Object.values(SCHEMA_FILES)].map((f) => path.join(schemaDir, f));
  return serviceSha256(codeDir, path.join(codeDir, '..', '..', 'package.json'), schemaFiles);
}
