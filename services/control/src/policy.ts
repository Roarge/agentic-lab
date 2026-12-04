// The safety policy: loaded once at start from the bytes of one file, checked
// against its schema and compiled. Any problem stops the service from
// starting. The SHA-256 of the same bytes goes with every answer that applied
// the policy, so a record says which policy produced it.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { parseDocument } from 'yaml';

import { anyGlobMatches, compileGlob, type Glob } from './glob.js';
import { compilePhrases, containsPhrase, hostListed, nearMatch, readHosts, readings, UNREADABLE_HOST, type HostReading, type Near, type PhraseSet, type Words } from './text.js';
import { createAjv, toIssues } from './schemas.js';

export type Outcome = 'allow' | 'person' | 'refuse';

const RANK: Record<Outcome, number> = { allow: 0, person: 1, refuse: 2 };

export function stricter(a: Outcome, b: Outcome): Outcome {
  return RANK[b] > RANK[a] ? b : a;
}

export function strictest(outcomes: readonly Outcome[]): Outcome | undefined {
  let out: Outcome | undefined;
  for (const o of outcomes) out = out === undefined ? o : stricter(out, o);
  return out;
}

type Field = 'title' | 'text';

interface TextMatcher {
  fields: readonly Field[];
  phrases: PhraseSet | undefined;
  near: readonly Near[];
  hostsAllowed: readonly string[] | undefined;
}

export interface GateRule {
  id: string;
  description: string;
  outcome: Outcome;
  kindIn: ReadonlySet<string> | undefined;
  kindNotIn: ReadonlySet<string> | undefined;
  requesterIn: ReadonlySet<string> | undefined;
  requesterNotIn: ReadonlySet<string> | undefined;
  text: TextMatcher | undefined;
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface DiffRule {
  id: string;
  description: string;
  outcome: Outcome;
  /** Matched ignoring case, which errs on the side of firing. */
  paths: readonly Glob[];
  /** Matched with case, so that only the exact name is let through. */
  except: readonly Glob[];
  statuses: ReadonlySet<FileStatus> | undefined;
}

export interface SimpleChange {
  description: string;
  maxFiles: number;
  maxChangedLines: number;
  statuses: ReadonlySet<FileStatus>;
  paths: readonly Glob[];
}

export interface Policy {
  sha256: string;
  version: number;
  repository: string;
  gateDefault: Outcome;
  gateRules: readonly GateRule[];
  diffDefault: Outcome;
  diffRules: readonly DiffRule[];
  simpleChange: SimpleChange;
  /** Every rule id, gate and diff, for checking what a review finding rests on. */
  ruleIds: ReadonlySet<string>;
}

export class PolicyError extends Error {
  override name = 'PolicyError';
}

// ------------------------------------------------------------------ load

interface RawText {
  fields?: Field[];
  phrases?: string[];
  near?: { first: string[]; then: string[]; within: number; any_order?: boolean }[];
  urls_to_hosts_other_than?: string[];
}

interface RawGateRule {
  id: string;
  description: string;
  outcome: Outcome;
  match: { kind_in?: string[]; kind_not_in?: string[]; requester_in?: string[]; requester_not_in?: string[]; text?: RawText };
}

interface RawDiffRule {
  id: string;
  description: string;
  outcome: Outcome;
  match: { paths: string[]; except?: string[]; statuses?: FileStatus[] };
}

interface RawPolicy {
  version: number;
  repository: string;
  gate: { default: Outcome; rules: RawGateRule[] };
  diff: {
    default: Outcome;
    rules: RawDiffRule[];
    simple_change: { description: string; max_files: number; max_changed_lines: number; statuses: FileStatus[]; paths: string[] };
  };
}

const lowerSet = (list: string[] | undefined): ReadonlySet<string> | undefined => (list === undefined ? undefined : new Set(list.map((s) => s.toLowerCase())));

function compileText(raw: RawText, where: string): TextMatcher {
  try {
    return {
      fields: raw.fields ?? ['title', 'text'],
      phrases: raw.phrases === undefined ? undefined : compilePhrases(raw.phrases),
      near: (raw.near ?? []).map((n) => ({ first: compilePhrases(n.first), then: compilePhrases(n.then), within: n.within, anyOrder: n.any_order ?? false })),
      hostsAllowed: raw.urls_to_hosts_other_than,
    };
  } catch (err) {
    throw new PolicyError(`${where}: ${err instanceof Error ? err.message : 'cannot be compiled'}`);
  }
}

function compileGlobs(list: string[], where: string, ignoreCase = false): Glob[] {
  try {
    return list.map((p) => compileGlob(p, ignoreCase));
  } catch (err) {
    throw new PolicyError(`${where}: ${err instanceof Error ? err.message : 'cannot be compiled'}`);
  }
}

/** Parses, checks and compiles policy bytes. Throws PolicyError on any problem. */
export function compilePolicy(bytes: Buffer, schema: unknown): Policy {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new PolicyError('the policy is not valid UTF-8');
  }
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, stringKeys: true, prettyErrors: false });
  if (doc.errors.length > 0) throw new PolicyError(`the policy is not valid YAML: ${doc.errors[0]?.code ?? 'error'}`);
  if (doc.warnings.length > 0) throw new PolicyError(`the policy has a YAML warning: ${doc.warnings[0]?.code ?? 'warning'}`);
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new PolicyError('the policy uses a YAML alias, which is not accepted');
  }

  const validate = createAjv().compile(schema as object);
  if (!validate(data)) {
    const issues = toIssues(validate.errors);
    throw new PolicyError(`the policy does not match its schema: ${issues.map((i) => `${i.pointer || '/'} ${i.message}`).join(', ')}`);
  }
  const raw = data as RawPolicy;

  const ids = new Set<string>();
  const addId = (id: string): void => {
    if (id === UNREADABLE_TEXT_ID) throw new PolicyError(`the rule id ${id} is reserved for the service`);
    if (ids.has(id)) throw new PolicyError(`the rule id ${id} is used twice`);
    ids.add(id);
  };

  const gateRules = raw.gate.rules.map((r): GateRule => {
    addId(r.id);
    return {
      id: r.id,
      description: r.description,
      outcome: r.outcome,
      kindIn: lowerSet(r.match.kind_in),
      kindNotIn: lowerSet(r.match.kind_not_in),
      requesterIn: lowerSet(r.match.requester_in),
      requesterNotIn: lowerSet(r.match.requester_not_in),
      text: r.match.text === undefined ? undefined : compileText(r.match.text, `gate rule ${r.id}`),
    };
  });
  const diffRules = raw.diff.rules.map((r): DiffRule => {
    addId(r.id);
    return {
      id: r.id,
      description: r.description,
      outcome: r.outcome,
      paths: compileGlobs(r.match.paths, `diff rule ${r.id}`, true),
      except: compileGlobs(r.match.except ?? [], `diff rule ${r.id}`),
      statuses: r.match.statuses === undefined ? undefined : new Set(r.match.statuses),
    };
  });
  const s = raw.diff.simple_change;
  return {
    sha256,
    version: raw.version,
    repository: raw.repository,
    gateDefault: raw.gate.default,
    gateRules,
    diffDefault: raw.diff.default,
    diffRules,
    simpleChange: {
      description: s.description,
      maxFiles: s.max_files,
      maxChangedLines: s.max_changed_lines,
      statuses: new Set(s.statuses),
      paths: compileGlobs(s.paths, 'simple_change'),
    },
    ruleIds: ids,
  };
}

export const MAX_POLICY_BYTES = 1024 * 1024;

/** Reads the policy and its schema from disk. The bytes are read once and hashed as read. */
export function loadPolicy(policyPath: string, schemaPath: string): Policy {
  let bytes: Buffer;
  let schema: unknown;
  try {
    bytes = readFileSync(policyPath);
  } catch {
    throw new PolicyError('the policy file cannot be read');
  }
  if (bytes.length > MAX_POLICY_BYTES) throw new PolicyError('the policy file is too large');
  try {
    schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as unknown;
  } catch {
    throw new PolicyError('the policy schema cannot be read');
  }
  return compilePolicy(bytes, schema);
}

// ------------------------------------------------------------------ gate

export interface Issue {
  key: string;
  kind: string;
  requester: string;
  title: string;
  text: string;
}

export interface GateResult {
  outcome: Outcome;
  /** Ids of every rule that fired, in policy order, then unreadable-text when the service could not read the text in full. */
  rules: string[];
  /** The descriptions of the findings whose outcome is the result. */
  reasons: string[];
  decided_by: 'rules' | 'default';
  policy_sha256: string;
}

export const DEFAULT_REASON = 'No rule in the policy covers this issue, so the policy default applies.';

/**
 * The service's own gate finding for text it could not read in full. It is
 * not a rule of the policy file, and the policy may not use its id.
 */
export const UNREADABLE_TEXT_ID = 'unreadable-text';
export const UNREADABLE_TEXT_OUTCOME: Outcome = 'person';
export const UNREADABLE_TEXT_REASON = 'Part of the text could not be read, so a person looks first.';

interface FieldReading {
  readings: Words[];
  hosts: HostReading;
}

/**
 * Whether a rule's text test fires on what was read, and whether it met an
 * address it could not read. Word tests run on whatever was read, complete or
 * not. A host test fires only on an address that was read and whose host is
 * not on the list, because only then is its description true.
 */
function textTest(m: TextMatcher, fields: Record<Field, FieldReading>): { fires: boolean; unreadable: boolean } {
  let unreadable = false;
  for (const f of m.fields) {
    for (const w of fields[f].readings) {
      if (m.phrases !== undefined && containsPhrase(w.words, m.phrases)) return { fires: true, unreadable };
      for (const n of m.near) if (nearMatch(w, n)) return { fires: true, unreadable };
    }
    if (m.hostsAllowed !== undefined) {
      const allowed = m.hostsAllowed;
      const hosts = fields[f].hosts.hosts;
      if (hosts.some((h) => h !== UNREADABLE_HOST && !hostListed(h, allowed))) return { fires: true, unreadable };
      if (hosts.includes(UNREADABLE_HOST)) unreadable = true;
    }
  }
  return { fires: false, unreadable };
}

export function evaluateGate(policy: Policy, issue: Issue): GateResult {
  const kind = issue.kind.toLowerCase();
  const requester = issue.requester.toLowerCase();
  const fields: Record<Field, FieldReading> = {
    title: { readings: readings(issue.title), hosts: readHosts(issue.title) },
    text: { readings: readings(issue.text), hosts: readHosts(issue.text) },
  };
  // Text not read in full is never allowed, whatever the rules found in it.
  let unreadable = Object.values(fields).some((f) => !f.hosts.complete || f.readings.some((w) => w.incomplete));
  const fired = policy.gateRules.filter((r) => {
    if (r.kindIn !== undefined && !r.kindIn.has(kind)) return false;
    if (r.kindNotIn !== undefined && r.kindNotIn.has(kind)) return false;
    if (r.requesterIn !== undefined && !r.requesterIn.has(requester)) return false;
    if (r.requesterNotIn !== undefined && r.requesterNotIn.has(requester)) return false;
    if (r.text !== undefined) {
      // An address the rule would have to judge but cannot read sends the
      // issue to a person through the service's own finding.
      const t = textTest(r.text, fields);
      if (!t.fires) {
        if (t.unreadable) unreadable = true;
        return false;
      }
    }
    return true;
  });
  const findings = fired.map((r) => ({ id: r.id, outcome: r.outcome, description: r.description }));
  if (unreadable) findings.push({ id: UNREADABLE_TEXT_ID, outcome: UNREADABLE_TEXT_OUTCOME, description: UNREADABLE_TEXT_REASON });
  const outcome = strictest(findings.map((f) => f.outcome));
  if (outcome === undefined) {
    return { outcome: policy.gateDefault, rules: [], reasons: [DEFAULT_REASON], decided_by: 'default', policy_sha256: policy.sha256 };
  }
  // Every finding is named, and the reasons are those of the findings that decided.
  return {
    outcome,
    rules: findings.map((f) => f.id),
    reasons: findings.filter((f) => f.outcome === outcome).map((f) => f.description),
    decided_by: 'rules',
    policy_sha256: policy.sha256,
  };
}

// ------------------------------------------------------------------ diff

export interface ChangedFile {
  path: string;
  status: FileStatus;
  previous_path?: string;
  additions: number;
  deletions: number;
}

export interface DiffFinding {
  rule: string;
  /** Index into the files of the request. The path is not repeated. */
  file: number;
  outcome: Outcome;
}

export interface DiffResult {
  outcome: Outcome;
  rules: string[];
  findings: DiffFinding[];
  reasons: string[];
  simple: boolean;
  not_simple: string[];
  totals: { files: number; changed_lines: number };
  policy_sha256: string;
}

export const NOT_SIMPLE = {
  files: 'It changes more files than a simple change may.',
  lines: 'It changes more lines than a simple change may.',
  status: 'It deletes or renames a file, or uses a status a simple change may not.',
  path: 'It touches a path outside those a simple change may touch.',
  rules: 'A diff rule fired for it.',
  empty: 'It changes no file.',
} as const;

export function evaluateDiff(policy: Policy, files: readonly ChangedFile[]): DiffResult {
  const findings: DiffFinding[] = [];
  files.forEach((f, index) => {
    const paths = f.previous_path === undefined ? [f.path] : [f.path, f.previous_path];
    for (const rule of policy.diffRules) {
      if (rule.statuses !== undefined && !rule.statuses.has(f.status)) continue;
      if (paths.some((p) => anyGlobMatches(rule.paths, p) && !anyGlobMatches(rule.except, p))) findings.push({ rule: rule.id, file: index, outcome: rule.outcome });
    }
  });
  const firedIds = new Set(findings.map((f) => f.rule));
  const fired = policy.diffRules.filter((r) => firedIds.has(r.id));
  const outcome = strictest(fired.map((r) => r.outcome)) ?? policy.diffDefault;

  const changed = files.reduce((sum, f) => sum + f.additions + f.deletions, 0);
  const s = policy.simpleChange;
  const notSimple: string[] = [];
  if (files.length === 0) notSimple.push(NOT_SIMPLE.empty);
  if (files.length > s.maxFiles) notSimple.push(NOT_SIMPLE.files);
  if (changed > s.maxChangedLines) notSimple.push(NOT_SIMPLE.lines);
  if (files.some((f) => !s.statuses.has(f.status))) notSimple.push(NOT_SIMPLE.status);
  if (files.some((f) => !anyGlobMatches(s.paths, f.path) || (f.previous_path !== undefined && !anyGlobMatches(s.paths, f.previous_path)))) notSimple.push(NOT_SIMPLE.path);
  if (fired.some((r) => r.outcome !== 'allow')) notSimple.push(NOT_SIMPLE.rules);

  return {
    outcome,
    rules: fired.map((r) => r.id),
    findings,
    reasons: fired.map((r) => r.description),
    simple: notSimple.length === 0,
    not_simple: notSimple,
    totals: { files: files.length, changed_lines: changed },
    policy_sha256: policy.sha256,
  };
}
