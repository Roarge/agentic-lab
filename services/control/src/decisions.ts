// What a model decided, checked beyond its schema. Every function here takes
// model output exactly as the caller received it. Anything that does not
// parse, does not match the schema or breaks a rule below is invalid, and an
// invalid decision never yields a value.

import { readModelOutput, type ModelOutputProblem } from './json.js';
import { changePathProblem, pathProblem } from './paths.js';
import { evaluateGate, stricter, type Issue, type Outcome, type Policy } from './policy.js';
import type { Schemas, ValidationIssue } from './schemas.js';

const PARSE_MESSAGES: Record<ModelOutputProblem, string> = {
  too_long: 'is longer than accepted',
  not_one_object: 'is not exactly one JSON object, bare or in one code fence',
  not_json: 'is not valid JSON',
  too_deep: 'is nested more deeply than accepted',
  too_many_tokens: 'has more structure than accepted',
  duplicate_key: 'repeats a key in one object',
};

/** The rules of a finding on the answer as a whole, one for each way readModelOutput can refuse it. */
export const PARSE_RULES = Object.keys(PARSE_MESSAGES) as ModelOutputProblem[];

export interface Checked<T> {
  valid: boolean;
  errors: ValidationIssue[];
  value: T | null;
}

function read<T>(schemas: Schemas, name: Parameters<Schemas['validate']>[0], output: unknown): Checked<T> {
  const parsed = readModelOutput(output);
  if (!parsed.ok) return { valid: false, errors: [{ pointer: '', rule: parsed.problem, message: PARSE_MESSAGES[parsed.problem] }], value: null };
  const errors = schemas.validate(name, parsed.value);
  if (errors.length > 0) return { valid: false, errors, value: null };
  return { valid: true, errors: [], value: parsed.value as T };
}

function finish<T>(checked: Checked<T>, extra: ValidationIssue[]): Checked<T> {
  if (extra.length === 0) return checked;
  return { valid: false, errors: extra.slice(0, 50), value: null };
}

// ------------------------------------------------------------------ gate

export interface GateVerdict {
  outcome: Outcome;
  concerns: string[];
  reason: string;
}

export function checkGateVerdict(schemas: Schemas, output: unknown): Checked<GateVerdict> {
  const checked = read<GateVerdict>(schemas, 'gate_verdict', output);
  if (!checked.valid || checked.value === null) return checked;
  const extra: ValidationIssue[] = [];
  if (checked.value.outcome === 'allow' && checked.value.concerns.length > 0) {
    extra.push({ pointer: '/concerns', rule: 'allow_without_concerns', message: 'names concerns although the outcome is allow' });
  }
  return finish(checked, extra);
}

export type ModelOutputState = 'valid' | 'invalid' | 'refused';

export interface CombinedGate {
  outcome: Outcome;
  /** Why the outcome is not allow, or null when it is. */
  cause: 'policy_rule' | 'classifier' | 'invalid_model_output' | null;
  reasons: string[];
  rules: { outcome: Outcome; rules: string[] };
  classifier: { outcome: Outcome | null; concerns: string[]; model_output: ModelOutputState; errors: ValidationIssue[] };
  policy_sha256: string;
}

export const CLASSIFIER_REASONS = {
  // A classifier may refuse for a reason other than scope, so the sentence names none.
  refuse: 'The task classifier judged that the issue should not be attempted.',
  person: 'The task classifier asked for a person to look first.',
  invalid: 'The task classifier gave no answer that could be read, so a person looks first.',
  refused: 'The task classifier declined to answer, so a person looks first.',
} as const;

/**
 * Applies the rules to the issue and combines their outcome with the
 * classifier's answer, taking the stricter. The rule outcome is always worked
 * out here, never taken from the caller.
 */
export function combineGate(policy: Policy, schemas: Schemas, issue: Issue, classifierOutput: unknown, classifierRefused: boolean): CombinedGate {
  const rules = evaluateGate(policy, issue);
  let classifier: CombinedGate['classifier'];
  let classifierOutcome: Outcome;
  let classifierReason: string | undefined;
  let classifierCause: CombinedGate['cause'];
  if (classifierRefused) {
    classifier = { outcome: null, concerns: [], model_output: 'refused', errors: [] };
    classifierOutcome = 'person';
    classifierReason = CLASSIFIER_REASONS.refused;
    classifierCause = 'invalid_model_output';
  } else {
    const checked = checkGateVerdict(schemas, classifierOutput);
    if (!checked.valid || checked.value === null) {
      classifier = { outcome: null, concerns: [], model_output: 'invalid', errors: checked.errors };
      classifierOutcome = 'person';
      classifierReason = CLASSIFIER_REASONS.invalid;
      classifierCause = 'invalid_model_output';
    } else {
      classifier = { outcome: checked.value.outcome, concerns: checked.value.concerns, model_output: 'valid', errors: [] };
      classifierOutcome = checked.value.outcome;
      classifierReason = classifierOutcome === 'allow' ? undefined : CLASSIFIER_REASONS[classifierOutcome];
      classifierCause = 'classifier';
    }
  }
  const outcome = stricter(rules.outcome, classifierOutcome);
  // The reasons of whichever side, or both, gave the outcome.
  const reasons: string[] = [];
  if (outcome !== 'allow') {
    if (rules.outcome === outcome) reasons.push(...rules.reasons);
    if (classifierOutcome === outcome && classifierReason !== undefined) reasons.push(classifierReason);
  }
  let cause: CombinedGate['cause'] = null;
  if (outcome !== 'allow') cause = rules.outcome === outcome ? 'policy_rule' : classifierCause;
  return {
    outcome,
    cause,
    reasons,
    rules: { outcome: rules.outcome, rules: rules.rules },
    classifier,
    policy_sha256: policy.sha256,
  };
}

// ------------------------------------------------------------------ plan

export interface PlanTest {
  file: string;
  name: string;
}

export interface Plan {
  issue_key: string;
  difficulty: 'simple' | 'medium' | 'hard';
  difficulty_reason: string;
  criteria: { criterion: string; tests: PlanTest[] }[];
  files_to_change?: string[];
  steps: string[];
}

const TEST_SUFFIXES = ['.test.mts', '.feature'];

/** True when a segment of the path starts with a dot, as .github, .husky or .a.test.mts do. A plan names no hidden file or folder. */
function hasDotSegment(p: string): boolean {
  return p.split('/').some((segment) => segment.startsWith('.'));
}

/**
 * Every rule a finding of checkPlan can name: the ways the answer as a
 * whole can fail, the keywords of the plan schema and the plan's own rules.
 * The runner, which checks a planner's answer during its run, writes a text
 * of its own for each and none for any other (D-074), and
 * scripts/test_plan_rules.py fails when its list and this one differ. The
 * tests of this service fail when checkPlan or the schema can give a rule
 * that is not here.
 */
export const PLAN_RULES = [
  'too_long',
  'not_one_object',
  'not_json',
  'too_deep',
  'too_many_tokens',
  'duplicate_key',
  'additionalProperties',
  'required',
  'type',
  'enum',
  'pattern',
  'uniqueItems',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'issue_key',
  'unknown_criterion',
  'criterion_repeated',
  'path',
  'dot_segment',
  'acceptance_folder',
  'test_file',
  'test_repeated',
  'test_shared',
  'criterion_unmapped',
] as const;

export function checkPlan(schemas: Schemas, output: unknown, issueKey: string, criterionIds: readonly string[]): Checked<Plan> {
  const checked = read<Plan>(schemas, 'plan', output);
  if (!checked.valid || checked.value === null) return checked;
  const plan = checked.value;
  const extra: ValidationIssue[] = [];
  const push = (pointer: string, rule: string, message: string): void => {
    extra.push({ pointer, rule, message });
  };

  if (plan.issue_key !== issueKey) push('/issue_key', 'issue_key', 'is not the key of the issue being planned');

  const expected = new Set(criterionIds);
  const mapped = new Set<string>();
  const testOwner = new Map<string, string>();
  const folder = `test/acceptance/${issueKey}/`;
  plan.criteria.forEach((c, i) => {
    const at = `/criteria/${String(i)}`;
    if (!expected.has(c.criterion)) push(`${at}/criterion`, 'unknown_criterion', 'is not an acceptance criterion of the issue');
    if (mapped.has(c.criterion)) push(`${at}/criterion`, 'criterion_repeated', 'is listed more than once');
    mapped.add(c.criterion);
    c.tests.forEach((t, j) => {
      const tp = `${at}/tests/${String(j)}`;
      const problem = pathProblem(t.file);
      if (problem !== undefined) {
        push(`${tp}/file`, 'path', `is not a plain relative path: it ${problem}`);
      } else {
        if (hasDotSegment(t.file)) push(`${tp}/file`, 'dot_segment', 'has a path segment that starts with a dot');
        if (!t.file.startsWith(folder) || t.file.length === folder.length) push(`${tp}/file`, 'acceptance_folder', "is not under the issue's acceptance test folder");
        if (!TEST_SUFFIXES.some((s) => t.file.endsWith(s))) push(`${tp}/file`, 'test_file', 'is not a test file: it must end in .test.mts or .feature');
      }
      // A test that fails must point at one criterion, so no test serves two.
      const id = `${t.file}\u0000${t.name}`;
      const owner = testOwner.get(id);
      if (owner === undefined) testOwner.set(id, c.criterion);
      else if (owner === c.criterion) push(tp, 'test_repeated', 'names the same test twice for one criterion');
      else push(tp, 'test_shared', 'names a test that is already named for another criterion');
    });
  });
  criterionIds.forEach((id, k) => {
    if (!mapped.has(id)) push('/criteria', 'criterion_unmapped', `leaves acceptance criterion number ${String(k + 1)} of the request without a test`);
  });
  (plan.files_to_change ?? []).forEach((f, i) => {
    const problem = pathProblem(f);
    if (problem !== undefined) push(`/files_to_change/${String(i)}`, 'path', `is not a plain relative path: it ${problem}`);
    else if (hasDotSegment(f)) push(`/files_to_change/${String(i)}`, 'dot_segment', 'has a path segment that starts with a dot');
    else if (f.startsWith('test/acceptance/')) push(`/files_to_change/${String(i)}`, 'acceptance_folder', 'is under the agreed acceptance tests, which a change does not touch');
  });
  return finish(checked, extra);
}

// ------------------------------------------------------------------ route

export interface Route {
  difficulty: 'simple' | 'medium' | 'hard';
  writer_model: string;
  effort: string;
  decided_by: 'router' | 'planner';
  overrode?: { writer_model: string; effort: string };
  reason?: string;
}

export interface RouteContext {
  models: readonly string[];
  planDifficulty: string;
  routerDefault: { writer_model: string; effort: string } | undefined;
}

export function checkRoute(schemas: Schemas, output: unknown, ctx: RouteContext): Checked<Route> {
  const checked = read<Route>(schemas, 'route', output);
  if (!checked.valid || checked.value === null) return checked;
  const route = checked.value;
  const extra: ValidationIssue[] = [];
  const models = new Set(ctx.models);
  if (route.difficulty !== ctx.planDifficulty) extra.push({ pointer: '/difficulty', rule: 'plan_difficulty', message: 'differs from the difficulty in the plan' });
  if (!models.has(route.writer_model)) extra.push({ pointer: '/writer_model', rule: 'known_model', message: 'is not one of the models in use' });
  if (route.overrode !== undefined) {
    if (!models.has(route.overrode.writer_model)) extra.push({ pointer: '/overrode/writer_model', rule: 'known_model', message: 'is not one of the models in use' });
    if (route.overrode.writer_model === route.writer_model && route.overrode.effort === route.effort) {
      extra.push({ pointer: '/overrode', rule: 'override_changes_nothing', message: 'is the same as the route chosen, so nothing was overridden' });
    }
  }
  const d = ctx.routerDefault;
  if (d !== undefined) {
    if (route.decided_by === 'router' && (route.writer_model !== d.writer_model || route.effort !== d.effort)) {
      extra.push({ pointer: '', rule: 'router_default', message: "differs from the router's default without being marked as an override" });
    }
    if (route.decided_by === 'planner' && route.overrode !== undefined && (route.overrode.writer_model !== d.writer_model || route.overrode.effort !== d.effort)) {
      extra.push({ pointer: '/overrode', rule: 'router_default', message: "is not the router's default" });
    }
  }
  return finish(checked, extra);
}

// ---------------------------------------------------------------- review

export type Basis =
  | { kind: 'acceptance_criterion'; criterion: string }
  | { kind: 'test'; file: string; name: string }
  | { kind: 'policy_rule'; rule: string }
  | { kind: 'behavioural_defect'; expected: string; observed: string }
  | { kind: 'weakened_check'; file: string; does: string };

/**
 * The ways a file of a change can weaken a check that a review may block on
 * (D-077). The list is closed: a blocking finding that names another way, or
 * a file that is not in the change, is treated as a comment. Each is a thing
 * a reviewer can see in the diff. The prompt in prompts/reviewer.system.md
 * names the same four, which a test holds it to.
 */
export const WEAKENED_CHECKS = ['overrides_agreed_step', 'changes_test_run', 'node_reaches_tests', 'loosens_existing_test'] as const;

export interface Finding {
  severity: 'blocking' | 'comment';
  rests_on?: Basis;
  path?: string;
  line?: number;
  message: string;
}

export interface ReviewVerdict {
  outcome: 'pass' | 'fail';
  next_attempt?: 'same_author' | 'stronger_author' | null;
  findings: Finding[];
}

export interface ReviewContext {
  criteria: readonly string[];
  tests: readonly PlanTest[];
  policy: Policy;
  /** The paths the change touches. */
  changedPaths: readonly string[];
  /** The files of the repository at the reviewed commit, when the caller sends them. */
  treePaths: readonly string[] | undefined;
}

export const DOWNGRADE_REASONS = {
  none: 'It names nothing it rests on.',
  criterion: 'It names an acceptance criterion the issue does not have.',
  test: 'It names a test that is not one of the agreed tests.',
  rule: 'It names a policy rule that is not a diff rule of the policy in force.',
  defect: 'It names a behavioural defect without a file, or in a file that is neither changed nor in the repository.',
  weakened: 'It names a weakened check in a file that is not in the change, or in a way that is not one of those listed.',
} as const;

export interface CheckedReview extends Checked<ReviewVerdict> {
  /** Pass or fail worked out from the findings that remain blocking. */
  outcome: 'pass' | 'fail' | null;
  model_outcome: 'pass' | 'fail' | null;
  downgraded: { finding: number; reason: string }[];
  /**
   * Blocking behavioural defects in a file outside the change, kept blocking
   * because no tree was sent to show the file does not exist. Indexes into
   * findings, so the caller can count them.
   */
  unanchored: number[];
  /** The verdict as it stands after the downgrade rule. */
  effective: ReviewVerdict | null;
}

/** Why a blocking finding does not rest on anything real, or undefined when it does. */
function downgradeReason(f: Finding, ctx: ReviewContext): string | undefined {
  const b = f.rests_on;
  if (b === undefined) return DOWNGRADE_REASONS.none;
  switch (b.kind) {
    case 'acceptance_criterion':
      return ctx.criteria.includes(b.criterion) ? undefined : DOWNGRADE_REASONS.criterion;
    case 'test':
      return ctx.tests.some((t) => t.file === b.file && t.name === b.name) ? undefined : DOWNGRADE_REASONS.test;
    case 'policy_rule':
      // Only a diff rule can be broken by a change. A gate rule judged the issue.
      return ctx.policy.diffRules.some((r) => r.id === b.rule) ? undefined : DOWNGRADE_REASONS.rule;
    case 'behavioural_defect':
      // A defect outside the change is still a defect: a caller the change did
      // not edit can break. Without the tree it stays blocking and is listed
      // as unanchored, because a wrong fail costs one more attempt and a wrong
      // pass ships the regression.
      if (f.path === undefined) return DOWNGRADE_REASONS.defect;
      if (ctx.changedPaths.includes(f.path)) return undefined;
      if (ctx.treePaths === undefined) return undefined;
      return ctx.treePaths.includes(f.path) ? undefined : DOWNGRADE_REASONS.defect;
    case 'weakened_check':
      // Only a file the change adds, alters or removes can be what weakens a
      // check, and only in one of the listed ways. The tree is no help here.
      // Both are compared exactly, so a file written in another form, case or
      // Unicode normalisation, or a way with a space or a capital, is a comment.
      return ctx.changedPaths.includes(b.file) && (WEAKENED_CHECKS as readonly string[]).includes(b.does) ? undefined : DOWNGRADE_REASONS.weakened;
  }
}

export function checkReviewVerdict(schemas: Schemas, output: unknown, ctx: ReviewContext): CheckedReview {
  const checked = read<ReviewVerdict>(schemas, 'review_verdict', output);
  const empty = { outcome: null, model_outcome: null, downgraded: [], unanchored: [], effective: null };
  if (!checked.valid || checked.value === null) return { ...checked, ...empty };
  const verdict = checked.value;
  const extra: ValidationIssue[] = [];
  verdict.findings.forEach((f, i) => {
    // A finding names a file as the change has it, and the runner lets far more into a change than a narrow form of a path
    // would take, so the path of a finding is held only to what the runner refuses (D-077).
    if (f.path !== undefined) {
      const problem = changePathProblem(f.path);
      if (problem !== undefined) extra.push({ pointer: `/findings/${String(i)}/path`, rule: 'path', message: `is not a plain relative path: it ${problem}` });
    }
    // The file of a weakened check is not held to the form of a path: any file that is not exactly one of the change's
    // makes that finding a comment below, and the rest of the verdict stands (D-077).
    if (f.rests_on?.kind === 'test') {
      const problem = changePathProblem(f.rests_on.file);
      if (problem !== undefined) extra.push({ pointer: `/findings/${String(i)}/rests_on/file`, rule: 'path', message: `is not a plain relative path: it ${problem}` });
    }
  });
  if (extra.length > 0) return { ...finish(checked, extra), ...empty };

  const downgraded: CheckedReview['downgraded'] = [];
  const unanchored: number[] = [];
  const findings = verdict.findings.map((f, i): Finding => {
    if (f.severity !== 'blocking') return f;
    const reason = downgradeReason(f, ctx);
    if (reason === undefined) {
      if (f.rests_on?.kind === 'behavioural_defect' && f.path !== undefined && !ctx.changedPaths.includes(f.path) && ctx.treePaths === undefined) unanchored.push(i);
      return f;
    }
    downgraded.push({ finding: i, reason });
    return { ...f, severity: 'comment' };
  });
  const outcome = findings.some((f) => f.severity === 'blocking') ? 'fail' : 'pass';
  const effective: ReviewVerdict = { outcome, findings };
  // next_attempt only means something after a fail. A fail the model did not
  // ask for, because it called the change a pass but left blocking findings,
  // carries none and the caller decides.
  if (outcome === 'fail') effective.next_attempt = verdict.outcome === 'fail' ? (verdict.next_attempt ?? null) : null;
  return { ...checked, outcome, model_outcome: verdict.outcome, downgraded, unanchored, effective };
}
