// Strict validation of every request body. Unknown fields are refused, and
// an error names the field at fault without repeating its value, because
// values hold prompts.

import type { AnswerCheckRequest } from './answers.js';
import { globProblem } from './glob.js';
import { MAX_TERMS, termProblem } from './identity.js';
import { pathProblem } from './patch.js';

export class ValidationError extends Error {
  override name = 'ValidationError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fields(input: unknown, where: string, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(input)) throw new ValidationError(`${where} must be a JSON object`);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new ValidationError(`${where} has a field that is not accepted: ${JSON.stringify(key.slice(0, 64))}`);
  }
  return input;
}

function str(obj: Record<string, unknown>, key: string, where: string, test: RegExp | ((s: string) => boolean), maxLength: number): string {
  const value = obj[key];
  if (typeof value !== 'string') throw new ValidationError(`${where}.${key} must be a string`);
  if (value.length === 0 || value.length > maxLength) throw new ValidationError(`${where}.${key} must be 1 to ${String(maxLength)} characters`);
  const ok = typeof test === 'function' ? test(value) : test.test(value);
  if (!ok) throw new ValidationError(`${where}.${key} is not in the accepted form`);
  return value;
}

function int(obj: Record<string, unknown>, key: string, where: string, min: number, max: number): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ValidationError(`${where}.${key} must be a whole number from ${String(min)} to ${String(max)}`);
  }
  return value;
}

function num(obj: Record<string, unknown>, key: string, where: string, min: number, max: number, exclusiveMin = false): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (exclusiveMin && value === min)) {
    throw new ValidationError(`${where}.${key} must be a number ${exclusiveMin ? 'above' : 'from'} ${String(min)}${exclusiveMin ? ' and at most' : ' to'} ${String(max)}`);
  }
  return value;
}

function stringList(obj: Record<string, unknown>, key: string, where: string, maxItems: number, check: (s: string) => string | undefined, minItems = 0): string[] {
  const value = obj[key];
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) {
    throw new ValidationError(`${where}.${key} must be a list of ${String(minItems)} to ${String(maxItems)} strings`);
  }
  const out: string[] = [];
  value.forEach((item, i) => {
    if (typeof item !== 'string') throw new ValidationError(`${where}.${key}[${String(i)}] must be a string`);
    const problem = check(item);
    if (problem !== undefined) throw new ValidationError(`${where}.${key}[${String(i)}] ${problem}`);
    out.push(item);
  });
  if (new Set(out).size !== out.length) throw new ValidationError(`${where}.${key} has a duplicate`);
  return out;
}

const PLAIN_TEXT = (s: string): boolean => !s.includes('\u0000');

// ------------------------------------------------------------- workspaces

/**
 * A merge of the default branch into the ref when the workspace is made
 * (D-063). author makes the runner's merge commit. append_only names the
 * files the append-only rule may settle, and closed the paths that may not
 * be in conflict at all.
 */
export interface MergeRequest {
  author: { name: string; email: string };
  append_only: string[];
  closed: string[];
}

export interface WorkspaceRequest {
  repo: string;
  ref: string;
  merge?: MergeRequest;
}

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
// Branch, tag or commit. No leading dash, no "..", no "@{", no trailing ".lock".
const REF = (s: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(s) && !s.includes('..') && !s.includes('//') && !s.endsWith('/') && !s.endsWith('.lock') && !s.endsWith('.');

/** The most paths merge.append_only may name, and the longest. */
export const MAX_APPEND_ONLY = 20;
const MAX_EXACT_PATH = 1024;

/**
 * Why a path or glob of a merge request cannot name a path that git holds:
 * U+FFFD, or a lone surrogate, which UTF-8 can only write as U+FFFD. The
 * runner refuses a merge that touches a path that is not strict UTF-8 or
 * holds U+FFFD, so a request that names one stands for no path it merges.
 */
function replacementProblem(p: string): string | undefined {
  return /[\uFFFD]|\p{Cs}/u.test(p) ? 'holds U+FFFD or a lone surrogate, which stand for no path the runner merges' : undefined;
}

/** Why a string is not an exact path of a file in the repository, if it is not. No glob characters. */
export function exactPathProblem(p: string): string | undefined {
  if (p.length === 0 || p.length > MAX_EXACT_PATH) return `must be 1 to ${String(MAX_EXACT_PATH)} characters`;
  if (/[\p{Cc}*?[\]\\]/u.test(p)) return 'holds a character that is not allowed in an exact path';
  if (pathProblem(p) !== undefined) return 'is not a path inside the repository';
  return replacementProblem(p);
}

export function parseWorkspaceRequest(input: unknown): WorkspaceRequest {
  const obj = fields(input, 'body', ['repo', 'ref', 'merge']);
  const repo = str(obj, 'repo', 'body', REPO, 201);
  if (repo.split('/').some((part) => part === '.' || part === '..' || part.endsWith('.git'))) {
    throw new ValidationError('body.repo is not in the accepted form');
  }
  const request: WorkspaceRequest = { repo, ref: str(obj, 'ref', 'body', REF, 200) };
  if (obj['merge'] !== undefined) {
    const m = fields(obj['merge'], 'body.merge', ['author', 'append_only', 'closed']);
    request.merge = {
      author: parseAuthor(m['author'], 'body.merge.author'),
      append_only: m['append_only'] === undefined ? [] : stringList(m, 'append_only', 'body.merge', MAX_APPEND_ONLY, exactPathProblem),
      closed: m['closed'] === undefined ? [] : stringList(m, 'closed', 'body.merge', 200, (g) => replacementProblem(g) ?? globProblem(g)),
    };
  }
  return request;
}

// ------------------------------------------------------------- agent runs

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

export interface PriceSet {
  input: number;
  output: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
}

export interface Policy {
  allowed_paths: string[];
  forbidden_paths: string[];
  max_files: number;
  max_changed_lines: number;
}

export interface RunRequest {
  /**
   * The ledger's ref of the reservation the run spends under. The runner
   * reads it from the control service before it starts the run, and the
   * amount held there is the run's cost cap.
   */
  reservation_ref: string;
  role: string;
  upstream: string;
  upstream_host: string;
  auth_header: 'x-api-key' | 'bearer';
  model: string;
  prices: PriceSet;
  long_prompt?: PriceSet & { threshold_tokens: number };
  /** The cost cap is not among them: it is the amount the reservation holds. */
  caps: { requests: number; max_in_flight: number; wall_clock_s: number; max_turns: number };
  allowed_betas: string[];
  drop_system_blocks?: string[];
  max_structural_tokens?: number;
  system_prompt: string;
  prompt: string;
  git_author: { name: string; email: string };
  effort: Effort;
  max_output_tokens: number;
  disable_experimental_betas: boolean;
  policy: Policy;
  identity_terms: string[];
  /**
   * Set for a planning run: the answer the harness would hand over is
   * checked by the control service during the run, and the session is asked
   * again with what was found (D-074).
   */
  answer_check?: AnswerCheckRequest;
  /**
   * Set for a review run, and only for one: the role is then reviewer. The
   * agent reads a copy of the workspace at head_sha with no other refs than
   * the base, the head and the agreed tests, and the material beside it.
   */
  review?: ReviewRequest;
}

/** The role of a run that reviews a change. It gets only the tools that read, and nothing it changes is kept. */
export const REVIEWER_ROLE = 'reviewer';

export interface ReviewRequest {
  /** The commit the change is read from. It has to be an ancestor of head_sha. */
  base_sha: string;
  /** The commit reviewed, which has to be the workspace's head. */
  head_sha: string;
  /** The tag of the agreed tests, the one tag the copy keeps, when the change has agreed tests. */
  tests_tag?: string;
  /** The files of the material folder, by name: what the reviewer reads beside the repository. */
  material: Record<string, string>;
}

/** A name in the material folder. */
export const MATERIAL_NAME = /^[a-z][a-z0-9-]{0,39}\.md$/;
export const MAX_MATERIAL_FILES = 8;
export const MAX_MATERIAL_BYTES = 256 * 1024;
// The form of the tag the planning lane makes, tests/<issue key>/v<n>.
const TESTS_TAG = /^tests\/[A-Z][A-Z0-9]{0,9}-[0-9]{1,6}\/v[1-9][0-9]{0,5}$/;

function parseReview(input: unknown): ReviewRequest {
  const where = 'body.review';
  const obj = fields(input, where, ['base_sha', 'head_sha', 'tests_tag', 'material']);
  const sha = (key: string): string => {
    const value = obj[key];
    if (typeof value !== 'string' || !FULL_SHA.test(value)) throw new ValidationError(`${where}.${key} must be a commit id of 40 lower-case hex characters`);
    return value;
  };
  const review: ReviewRequest = { base_sha: sha('base_sha'), head_sha: sha('head_sha'), material: {} };
  if (review.base_sha === review.head_sha) throw new ValidationError(`${where}.base_sha and ${where}.head_sha must differ`);
  if (obj['tests_tag'] !== undefined) review.tests_tag = str(obj, 'tests_tag', where, TESTS_TAG, 40);
  const material = obj['material'];
  if (typeof material !== 'object' || material === null || Array.isArray(material)) throw new ValidationError(`${where}.material must be an object of files`);
  const entries = Object.entries(material as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MAX_MATERIAL_FILES) throw new ValidationError(`${where}.material must hold 1 to ${String(MAX_MATERIAL_FILES)} files`);
  for (const [name, text] of entries) {
    // The name is not repeated: it is the caller's text.
    if (!MATERIAL_NAME.test(name)) throw new ValidationError(`${where}.material has a file name that is not accepted`);
    if (typeof text !== 'string' || !PLAIN_TEXT(text) || Buffer.byteLength(text) > MAX_MATERIAL_BYTES) {
      throw new ValidationError(`${where}.material.${name} must be text of at most ${String(MAX_MATERIAL_BYTES)} bytes`);
    }
    review.material[name] = text;
  }
  return review;
}

const RUN_FIELDS = [
  'reservation_ref',
  'role',
  'upstream',
  'auth_header',
  'model',
  'prices',
  'long_prompt',
  'caps',
  'allowed_betas',
  'drop_system_blocks',
  'max_structural_tokens',
  'system_prompt',
  'prompt',
  'git_author',
  'effort',
  'max_output_tokens',
  'disable_experimental_betas',
  'policy',
  'identity_terms',
  'answer_check',
  'review',
] as const;
const PRICE_FIELDS = ['input', 'output', 'cache_read', 'cache_write_5m', 'cache_write_1h'] as const;

// The form of a ref in the ledger of the control service.
export const RESERVATION_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/;
const ROLE = /^[a-z][a-z0-9_-]{0,31}$/;
const BETA_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
// The same forms the harness accepts for git_author.
const AUTHOR_NAME = /^[^\p{Cc}<>]{1,200}$/u;
const AUTHOR_EMAIL = /^[^\s\p{Cc}<>@]{1,100}@[^\s\p{Cc}<>@]{1,200}$/u;
const MAX_PROMPT = 1024 * 1024;
const MAX_PRICE = 1_000_000;

function prices(input: unknown, where: string, extra: readonly string[] = []): Record<string, number> {
  const obj = fields(input, where, [...PRICE_FIELDS, ...extra]);
  const out: Record<string, number> = {};
  for (const key of PRICE_FIELDS) out[key] = num(obj, key, where, 0, MAX_PRICE);
  return out;
}

function upstream(value: unknown, allowedHosts: ReadonlySet<string>): { url: string; host: string } {
  if (typeof value !== 'string' || value.length > 500 || !/^[\x21-\x7e]+$/.test(value) || value.includes('\\') || value.includes('@')) {
    throw new ValidationError('body.upstream must be an https URL');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError('body.upstream must be an https URL');
  }
  if (url.protocol !== 'https:' || url.search !== '' || url.hash !== '' || value.includes('?') || value.includes('#')) {
    throw new ValidationError('body.upstream must be an https URL without a query');
  }
  if (!allowedHosts.has(url.host)) throw new ValidationError('body.upstream names a host that is not allowed');
  return { url: value.replace(/\/+$/, ''), host: url.host };
}

// The forms the control service takes for an issue key and a criterion id.
const ISSUE_KEY = /^[A-Z][A-Z0-9]{0,9}-[0-9]{1,6}$/;
const CRITERION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const MAX_ANSWER_TRIES = 3;
const MAX_AGAIN_PROMPT = 16 * 1024;
const FINDINGS_PLACE = '{{findings}}';

// The forms the control service takes for a test of a plan.
const MAX_TESTS = 200;

function parseAnswerCheck(input: unknown): AnswerCheckRequest {
  const where = 'body.answer_check';
  const kind = (input as Record<string, unknown> | null)?.['kind'];
  if (kind === 'review') return parseReviewCheck(input);
  const obj = fields(input, where, ['kind', 'issue_key', 'criteria', 'tries', 'again_prompt']);
  if (obj['kind'] !== 'plan') throw new ValidationError(`${where}.kind must be "plan" or "review"`);
  const criteria = stringList(obj, 'criteria', where, 50, (c) => (CRITERION_ID.test(c) ? undefined : 'is not a criterion id'), 1);
  if (new Set(criteria).size !== criteria.length) throw new ValidationError(`${where}.criteria names a criterion twice`);
  const again = str(obj, 'again_prompt', where, PLAIN_TEXT, MAX_AGAIN_PROMPT);
  if (again.split(FINDINGS_PLACE).length !== 2) throw new ValidationError(`${where}.again_prompt must hold ${FINDINGS_PLACE} once`);
  return {
    kind: 'plan',
    issue_key: str(obj, 'issue_key', where, ISSUE_KEY, 20),
    criteria,
    tries: int(obj, 'tries', where, 1, MAX_ANSWER_TRIES),
    again_prompt: again,
  };
}

function parseReviewCheck(input: unknown): AnswerCheckRequest {
  const where = 'body.answer_check';
  const obj = fields(input, where, ['kind', 'criteria', 'tests', 'tries', 'again_prompt']);
  const criteria = stringList(obj, 'criteria', where, 50, (c) => (CRITERION_ID.test(c) ? undefined : 'is not a criterion id'), 1);
  if (new Set(criteria).size !== criteria.length) throw new ValidationError(`${where}.criteria names a criterion twice`);
  const list = obj['tests'];
  if (!Array.isArray(list) || list.length > MAX_TESTS) throw new ValidationError(`${where}.tests must be a list of at most ${String(MAX_TESTS)} tests`);
  const tests = list.map((t, i) => {
    const tw = `${where}.tests[${String(i)}]`;
    const one = fields(t, tw, ['file', 'name']);
    return { file: str(one, 'file', tw, PLAIN_TEXT, 400), name: str(one, 'name', tw, PLAIN_TEXT, 400) };
  });
  const again = str(obj, 'again_prompt', where, PLAIN_TEXT, MAX_AGAIN_PROMPT);
  if (again.split(FINDINGS_PLACE).length !== 2) throw new ValidationError(`${where}.again_prompt must hold ${FINDINGS_PLACE} once`);
  return { kind: 'review', criteria, tests, tries: int(obj, 'tries', where, 1, MAX_ANSWER_TRIES), again_prompt: again };
}

export function parseRunRequest(input: unknown, allowedHosts: ReadonlySet<string>): RunRequest {
  const obj = fields(input, 'body', RUN_FIELDS);
  // First, so that a caller from before the reservation was asked for is told what is missing.
  const reservationRef = str(obj, 'reservation_ref', 'body', RESERVATION_REF, 64);
  const role = str(obj, 'role', 'body', ROLE, 32);
  const up = upstream(obj['upstream'], allowedHosts);
  const auth = obj['auth_header'];
  if (auth !== 'x-api-key' && auth !== 'bearer') throw new ValidationError('body.auth_header must be "x-api-key" or "bearer"');
  const model = str(obj, 'model', 'body', MODEL_ID, 200);
  const priceSet = prices(obj['prices'], 'body.prices') as unknown as PriceSet;

  let longPrompt: RunRequest['long_prompt'];
  if (obj['long_prompt'] !== undefined) {
    const lp = prices(obj['long_prompt'], 'body.long_prompt', ['threshold_tokens']);
    const lpObj = obj['long_prompt'] as Record<string, unknown>;
    longPrompt = { ...(lp as unknown as PriceSet), threshold_tokens: int(lpObj, 'threshold_tokens', 'body.long_prompt', 1, 100_000_000) };
  }

  // A cost cap in the request is refused, not ignored: the cap is the amount the reservation holds.
  const capsObj = fields(obj['caps'], 'body.caps', ['requests', 'max_in_flight', 'wall_clock_s', 'max_turns']);
  const caps = {
    requests: int(capsObj, 'requests', 'body.caps', 1, 10_000_000),
    max_in_flight: int(capsObj, 'max_in_flight', 'body.caps', 1, 16),
    wall_clock_s: int(capsObj, 'wall_clock_s', 'body.caps', 10, 86_400),
    max_turns: int(capsObj, 'max_turns', 'body.caps', 1, 1000),
  };

  const allowedBetas = stringList(obj, 'allowed_betas', 'body', 64, (s) => (BETA_NAME.test(s) ? undefined : 'is not a beta name'));

  // The proxy's own limits, so that a bad value is refused here and not when the proxy is armed.
  let dropSystemBlocks: string[] | undefined;
  if (obj['drop_system_blocks'] !== undefined) {
    const value = obj['drop_system_blocks'];
    if (!Array.isArray(value) || value.length > 16 || !value.every((t) => typeof t === 'string' && t.length >= 1 && t.length <= 500 && t.trim() !== '')) {
      throw new ValidationError('body.drop_system_blocks must be a list of up to 16 texts of 1 to 500 characters, not only whitespace');
    }
    dropSystemBlocks = value as string[];
  }
  let maxStructuralTokens: number | undefined;
  if (obj['max_structural_tokens'] !== undefined) maxStructuralTokens = int(obj, 'max_structural_tokens', 'body', 1_000, 20_000_000);

  const systemPrompt = str(obj, 'system_prompt', 'body', PLAIN_TEXT, MAX_PROMPT);
  const prompt = str(obj, 'prompt', 'body', PLAIN_TEXT, MAX_PROMPT);
  if (systemPrompt.trim() === '' || prompt.trim() === '') throw new ValidationError('body.system_prompt and body.prompt must not be blank');

  const { name, email } = parseAuthor(obj['git_author'], 'body.git_author');

  const effort = obj['effort'];
  if (typeof effort !== 'string' || !(EFFORT_LEVELS as readonly string[]).includes(effort)) {
    throw new ValidationError(`body.effort must be one of ${EFFORT_LEVELS.join(', ')}`);
  }
  // The harness's limit. Claude Code caps an unknown model id at 128000.
  const maxOutputTokens = int(obj, 'max_output_tokens', 'body', 1, 128_000);
  const disableBetas = obj['disable_experimental_betas'];
  if (typeof disableBetas !== 'boolean') throw new ValidationError('body.disable_experimental_betas must be true or false');

  const policy = parsePolicy(obj['policy'], 'body.policy');
  const identityTerms = parseTerms(obj['identity_terms'], 'body.identity_terms');

  const run: RunRequest = {
    reservation_ref: reservationRef,
    role,
    upstream: up.url,
    upstream_host: up.host,
    auth_header: auth,
    model,
    prices: priceSet,
    caps,
    allowed_betas: allowedBetas,
    system_prompt: systemPrompt,
    prompt,
    git_author: { name, email },
    effort: effort as Effort,
    max_output_tokens: maxOutputTokens,
    disable_experimental_betas: disableBetas,
    policy,
    identity_terms: identityTerms,
  };
  if (longPrompt !== undefined) run.long_prompt = longPrompt;
  if (obj['answer_check'] !== undefined) run.answer_check = parseAnswerCheck(obj['answer_check']);
  if (dropSystemBlocks !== undefined) run.drop_system_blocks = dropSystemBlocks;
  if (maxStructuralTokens !== undefined) run.max_structural_tokens = maxStructuralTokens;
  if (obj['review'] !== undefined) run.review = parseReview(obj['review']);
  // A reviewer always reads a review's copy with only the tools that read, and only a reviewer does.
  if ((role === REVIEWER_ROLE) !== (run.review !== undefined)) throw new ValidationError(`body.review is given exactly when body.role is "${REVIEWER_ROLE}"`);
  // A reviewer's answer is always checked as a verdict during the run, and a writer's never is.
  if (role === REVIEWER_ROLE && run.answer_check === undefined) throw new ValidationError(`body.answer_check is required for the role "${REVIEWER_ROLE}"`);
  if (run.answer_check !== undefined && (run.answer_check.kind === 'review') !== (role === REVIEWER_ROLE)) {
    throw new ValidationError(`body.answer_check.kind is "review" exactly for the role "${REVIEWER_ROLE}"`);
  }
  return run;
}

/** The rules a change is inspected under: the same for a writer's patches and a prepared change. */
function parsePolicy(value: unknown, where: string): Policy {
  const policyObj = fields(value, where, ['allowed_paths', 'forbidden_paths', 'max_files', 'max_changed_lines']);
  return {
    allowed_paths: stringList(policyObj, 'allowed_paths', where, 200, globProblem, 1),
    forbidden_paths: stringList(policyObj, 'forbidden_paths', where, 200, globProblem),
    max_files: int(policyObj, 'max_files', where, 1, 100_000),
    max_changed_lines: int(policyObj, 'max_changed_lines', where, 1, 10_000_000),
  };
}

/**
 * What git 2.43 counts as crud (ident.c) and removes from both ends of a
 * name and of an address when it writes an author or committer: a byte up to
 * the space, and , : ; < > " \ and '. Inside, it drops a line feed, < and >.
 * The forms above already refuse spaces at the ends, controls, < and >.
 */
const GIT_CRUD_END = /^[,:;"\\']|[,:;"\\']$/;

/**
 * A git author, as the harness accepts git_author: a name and an address, in
 * the same forms for a run and a merge, and only as git writes them, so that
 * a commit's author is the one asked for.
 */
export function parseAuthor(value: unknown, where: string): { name: string; email: string } {
  const authorObj = fields(value, where, ['name', 'email']);
  const name = str(authorObj, 'name', where, AUTHOR_NAME, 200);
  if (name !== name.trim() || GIT_CRUD_END.test(name)) throw new ValidationError(`${where}.name is not in the accepted form`);
  const email = str(authorObj, 'email', where, AUTHOR_EMAIL, 301);
  if (GIT_CRUD_END.test(email)) throw new ValidationError(`${where}.email is not in the accepted form`);
  return { name, email };
}

/** identity_terms: required, may be an explicit empty list. Errors never repeat a term. */
export function parseTerms(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_TERMS) throw new ValidationError(`${where} must be a list of at most ${String(MAX_TERMS)} strings`);
  value.forEach((term, i) => {
    const problem = termProblem(term);
    if (problem !== undefined) throw new ValidationError(`${where}[${String(i)}] ${problem}`);
  });
  return value as string[];
}

// ----------------------------------------------------------- identity scan

export interface IdentityScanRequest {
  terms: string[];
  texts: Record<string, string>;
}

export const MAX_SCAN_TEXTS = 20;
export const MAX_SCAN_BYTES = 200_000;

export function parseIdentityScanRequest(input: unknown): IdentityScanRequest {
  const obj = fields(input, 'body', ['terms', 'texts']);
  const terms = parseTerms(obj['terms'], 'body.terms');
  const texts = obj['texts'];
  if (!isRecord(texts)) throw new ValidationError('body.texts must be an object of names to strings');
  const names = Object.keys(texts);
  if (names.length > MAX_SCAN_TEXTS) throw new ValidationError(`body.texts may hold at most ${String(MAX_SCAN_TEXTS)} texts`);
  let total = 0;
  for (const name of names) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) throw new ValidationError('body.texts has a name that is not 1 to 64 letters, digits, dots, dashes or underscores');
    const text = texts[name];
    if (typeof text !== 'string') throw new ValidationError(`body.texts.${name} must be a string`);
    total += Buffer.byteLength(text);
  }
  if (total > MAX_SCAN_BYTES) throw new ValidationError(`body.texts must hold at most ${String(MAX_SCAN_BYTES)} bytes in total`);
  return { terms, texts: texts as Record<string, string> };
}

// ------------------------------------------------------- verify, push, tag

export interface VerifyRequest {
  command: string[];
  timeout_s: number;
}

export function parseVerifyRequest(input: unknown): VerifyRequest {
  const obj = fields(input, 'body', ['command', 'timeout_s']);
  const command = obj['command'];
  if (!Array.isArray(command) || command.length === 0 || command.length > 64) throw new ValidationError('body.command must be a list of 1 to 64 strings');
  command.forEach((part, i) => {
    if (typeof part !== 'string' || part.length === 0 || part.length > 4096 || part.includes('\u0000')) {
      throw new ValidationError(`body.command[${String(i)}] must be a string of 1 to 4096 characters`);
    }
  });
  return { command: command as string[], timeout_s: int(obj, 'timeout_s', 'body', 1, 7200) };
}

export interface TestsBeforeRequest {
  /** The issue whose agreed tests are under test/acceptance/<key>/. */
  key: string;
  /** The time allowed for each of the two runs of the suite. */
  timeout_s: number;
}

export function parseTestsBeforeRequest(input: unknown): TestsBeforeRequest {
  const obj = fields(input, 'body', ['key', 'timeout_s']);
  return { key: str(obj, 'key', 'body', /^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,8}$/, 20), timeout_s: int(obj, 'timeout_s', 'body', 30, 3600) };
}

export interface PushRequest {
  branch: string;
  force: boolean;
  /** The commit the caller verified. The push is refused unless the workspace head is exactly this. */
  expect_sha: string;
}

const FULL_SHA = /^[0-9a-f]{40}$/;

function expectSha(obj: Record<string, unknown>): string {
  const value = obj['expect_sha'];
  if (typeof value !== 'string' || !FULL_SHA.test(value)) throw new ValidationError('body.expect_sha must be a commit id of 40 lower-case hex characters');
  return value;
}

export function parsePushRequest(input: unknown): PushRequest {
  const obj = fields(input, 'body', ['branch', 'force', 'expect_sha']);
  const branch = str(obj, 'branch', 'body', REF, 200);
  const force = obj['force'];
  if (force !== undefined && typeof force !== 'boolean') throw new ValidationError('body.force must be true or false');
  return { branch, force: force === true, expect_sha: expectSha(obj) };
}

export interface TagRequest {
  tag: string;
  /** As for a push. */
  expect_sha: string;
}

export function parseTagRequest(input: unknown): TagRequest {
  const obj = fields(input, 'body', ['tag', 'expect_sha']);
  return { tag: str(obj, 'tag', 'body', REF, 200), expect_sha: expectSha(obj) };
}

/**
 * A request to record one real stream through the proxy (D-140): one small
 * message to the model with the prompt, at most MAX_RECORD_TOKENS out,
 * under a reservation of the kind run, as a run's spend is held.
 */
export interface StreamRecordingRequest {
  reservation_ref: string;
  upstream: string;
  upstream_host: string;
  auth_header: 'x-api-key' | 'bearer';
  model: string;
  prompt: string;
  max_tokens: number;
}

export const MAX_RECORD_PROMPT = 200;
export const MAX_RECORD_TOKENS = 64;
// Printable text on one line, so the request body stays a few words.
const RECORD_PROMPT = /^[^\p{Cc}\p{Cf}]+$/u;

export function parseStreamRecordingRequest(input: unknown, allowedHosts: ReadonlySet<string>): StreamRecordingRequest {
  const obj = fields(input, 'body', ['reservation_ref', 'upstream', 'auth_header', 'model', 'prompt', 'max_tokens']);
  const reservationRef = str(obj, 'reservation_ref', 'body', RESERVATION_REF, 64);
  const up = upstream(obj['upstream'], allowedHosts);
  const auth = obj['auth_header'];
  if (auth !== 'x-api-key' && auth !== 'bearer') throw new ValidationError('body.auth_header must be "x-api-key" or "bearer"');
  const model = str(obj, 'model', 'body', MODEL_ID, 200);
  const prompt = str(obj, 'prompt', 'body', RECORD_PROMPT, MAX_RECORD_PROMPT);
  if (prompt.trim() === '') throw new ValidationError('body.prompt must not be blank');
  const maxTokens = int(obj, 'max_tokens', 'body', 1, MAX_RECORD_TOKENS);
  return { reservation_ref: reservationRef, upstream: up.url, upstream_host: up.host, auth_header: auth, model, prompt, max_tokens: maxTokens };
}

/** The providers whose list of models the proxy can read, each in its own format (D-144). */
export const LIST_PROVIDERS = ['anthropic', 'fireworks'] as const;
export type ListProvider = (typeof LIST_PROVIDERS)[number];

export interface ModelListRequest {
  provider: ListProvider;
}

export function parseModelListRequest(input: unknown): ModelListRequest {
  const obj = fields(input, 'body', ['provider']);
  const provider = obj['provider'];
  if (provider !== 'anthropic' && provider !== 'fireworks') throw new ValidationError('body.provider must be "anthropic" or "fireworks"');
  return { provider };
}

// ------------------------------------------------------- prepared changes

/**
 * The name of a prepared change (D-157): its file is <name>.patch in the
 * runner's folder of prepared changes. Lower-case letters, digits and
 * hyphens, so that it names a file in that folder and nothing outside it.
 */
export const PREPARED_NAME = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * A change that no model writes, applied to a workspace's head in place of a
 * writer's run and inspected as a writer's patches are: the author its commit
 * carries, the rules it is inspected under and the identity terms it is
 * scanned for.
 */
export interface PreparedChangeRequest {
  change: string;
  git_author: { name: string; email: string };
  policy: Policy;
  identity_terms: string[];
}

export function parsePreparedChangeRequest(input: unknown): PreparedChangeRequest {
  const obj = fields(input, 'body', ['change', 'git_author', 'policy', 'identity_terms']);
  return {
    change: str(obj, 'change', 'body', PREPARED_NAME, 40),
    git_author: parseAuthor(obj['git_author'], 'body.git_author'),
    policy: parsePolicy(obj['policy'], 'body.policy'),
    identity_terms: parseTerms(obj['identity_terms'], 'body.identity_terms'),
  };
}

export const WORKSPACE_ID = /^w[0-9a-f]{16}$/;
export const RUN_ID = /^r[0-9a-f]{16}$/;
