// Which hold each run of a replay of a write starts under. Since D-092 such a replay holds its review in the same execution,
// so Plan the spend makes two holds of the kind run: the writer's, with the ref ending -run, and the review's, with the ref
// ending -review. The groups are sorted by name, so the review's comes first. Prepare run took the first hold of the kind
// run, which was the review's, at Anthropic. A writer at Fireworks was then refused by the runner with
// reservation_other_provider and the replay ended as run_not_started (Run log rows 813 and 814, 9 December 2026). A writer
// at Anthropic passed the provider check and ran capped by the review's hold, and its review then found its ref used.
// The cases follow the replay from Pick one issue through Plan the spend to the start of the writer and of the reviewer,
// with the configuration the loop is given, and hold each start to the hold of its own part.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const sha = (c) => c.repeat(40);
const KEY = 'ROA-11';
const TAG = 'tests/' + KEY + '/v1';
const tags = { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] };
const issue = { id: 'uuid-' + KEY, key: KEY, title: 'Read the forecast', url: 'https://linear.app/x/' + KEY, text: '### 1. It works', labels: ['Feature', 'Maintainer'], updated_at: '2026-12-01T00:00:00Z' };
const planned = { id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: KEY, tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan', started_at: '2026-12-04T08:00:00.000Z',
  plan: JSON.stringify({ criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/' + KEY + '/a.test.ts', name: 'works' }] }] }) };
const shown = (holds) => JSON.stringify(holds.map((h) => [h.ref, h.kind, h.provider, h.usd, h.parts.map((p) => p.what).join('+')]));
// A writer's cap that is not the reviewer's, so that a start under the wrong hold shows in the cap as well.
const CAP = 0.7;
ok('the reviewer is at Anthropic and its cap is not the writer\'s cap in these cases', config.models[config.reviewer.model].provider === 'anthropic' && config.reviewer.caps.cost_usd !== CAP);

const replayOf = (model) => {
  const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-09T10:52:43.597Z', replay: { issue_key: KEY, model, stage: 'write', effort: '', cost_cap_usd: CAP, set: false, expect: '' } };
  const pick = run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [planned] }, tags)[0].json;
  const holds = run(code('Plan the spend'), { 'Parse configuration': base, 'Pick one issue': pick, 'Choose the issue': { issue } }, {}, { executionId: 3200 }).map((i) => i.json);
  const prep = run(code('Prepare run'), { 'Pick one issue': pick, 'Plan the spend': holds }, { statusCode: 201, body: { workspace_id: 'w1', base_sha: commitOf(TAG) } })[0].json;
  return { base, pick, holds, prep };
};

for (const [model, provider] of [['hy4-flash', 'fireworks'], ['claude-haiku-5-5', 'anthropic']]) {
  const { base, pick, holds, prep } = replayOf(model);
  ok(model + ': the replay is a write at ' + provider + ' with the cap it asked for', pick.stage === 'write' && pick.replay === true && pick.provider === provider && pick.run_body.caps.cost_usd === CAP,
    JSON.stringify([pick.stage, pick.replay, pick.provider, pick.run_body && pick.run_body.caps]));
  const runHold = holds.find((h) => h.parts.some((p) => p.what === 'run'));
  const reviewHold = holds.find((h) => h.parts.some((p) => p.what === 'review'));
  ok(model + ': the writer and the review each have a hold of the kind run, under refs of their own', holds.length === 2 && !!runHold && !!reviewHold && runHold !== reviewHold
    && runHold.kind === 'run' && reviewHold.kind === 'run' && runHold.ref.endsWith('-run') && reviewHold.ref.endsWith('-review'), shown(holds));

  // The writer's start names a ref, and the runner takes the provider and the cap from what the ledger holds under it.
  const named = prep.start_body ? holds.find((h) => h.ref === prep.start_body.reservation_ref) : undefined;
  ok(model + ': the writer starts under the run\'s own hold', prep.ok === true && !!named && named.ref === runHold.ref && named.parts.length === 1 && named.parts[0].what === 'run',
    JSON.stringify([prep.ok, prep.cause, prep.start_body && prep.start_body.reservation_ref]) + ' ' + shown(holds));
  ok(model + ': at the writer\'s provider, so the runner does not refuse it as reservation_other_provider', !!named && named.provider === provider && named.provider === config.models[model].provider,
    named ? named.provider : 'no hold');
  ok(model + ': and capped at the writer\'s cap, not the reviewer\'s', !!named && named.usd === CAP, named ? String(named.usd) : 'no hold');

  // The reviewer of the same replay starts under the review's hold, which the writer has then left unused.
  const head = sha('5');
  const change = { statusCode: 200, body: { head, diff: 'diff --git a/src/forecast.ts b/src/forecast.ts\n@@ -1 +1,2 @@\n+a\n', files: [{ status: 'M', path: 'src/forecast.ts' }],
    commits: [{ message: 'Read the forecast', author_name: 'Ines Calder', date: '2026-12-09' }] } };
  const composed = run(code('Compose the review'), { 'Parse configuration': base, 'Pick one issue': pick, 'Choose the issue': { issue }, 'Plan the spend': holds,
    'Prepare run': { ...prep, review_base: commitOf(TAG) }, 'Assess run': { head_sha: head }, 'Assess checks': { ok: true }, 'Get the change for review': change }, planned)[0].json;
  ok(model + ': the reviewer starts under the review\'s hold, at Anthropic and at the reviewer\'s cap', composed.wanted === true && !!composed.start_body
    && composed.start_body.reservation_ref === reviewHold.ref && reviewHold.provider === 'anthropic' && reviewHold.usd === config.reviewer.caps.cost_usd,
    JSON.stringify([composed.cause, composed.detail, composed.start_body && composed.start_body.reservation_ref]));
  ok(model + ': the two starts never name one ref, which the runner would refuse the second time as reservation_used', !!prep.start_body && !!composed.start_body
    && prep.start_body.reservation_ref !== composed.start_body.reservation_ref);
}

// A live write holds no review, and its writer starts under its run's hold as before.
{
  const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-09T10:52:43.597Z', replay: null };
  const pick = run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [planned] }, tags)[0].json;
  const holds = run(code('Plan the spend'), { 'Parse configuration': base, 'Pick one issue': pick, 'Choose the issue': { issue } }, {}, { executionId: 3201 }).map((i) => i.json);
  // A live write starts from the default branch merged into the tag, so the runner gives an account of that merge.
  const merge = { outcome: 'up_to_date', default_branch: pick.default_branch, default_sha: sha('d'), head_sha: commitOf(TAG), conflicts: [], appended: [] };
  const prep = run(code('Prepare run'), { 'Pick one issue': pick, 'Plan the spend': holds }, { statusCode: 201, body: { workspace_id: 'w1', base_sha: commitOf(TAG), merge } })[0].json;
  ok('a live write holds no review, and its writer starts under the run\'s hold', pick.stage === 'write' && pick.replay === false && !holds.some((h) => h.parts.some((p) => p.what === 'review'))
    && prep.ok === true && prep.start_body.reservation_ref === holds.find((h) => h.parts.some((p) => p.what === 'run')).ref, shown(holds));
}

// A plan of the spend with a hold of the kind run for the review alone, as a takeover makes, gives a writer nothing to start under.
{
  const { pick, holds } = replayOf('hy4-flash');
  const prep = run(code('Prepare run'), { 'Pick one issue': pick, 'Plan the spend': holds.filter((h) => !h.parts.some((p) => p.what === 'run')) },
    { statusCode: 201, body: { workspace_id: 'w1', base_sha: commitOf(TAG) } })[0].json;
  ok('a writer with only the review\'s hold planned is not started under it', prep.ok === false && prep.cause === 'run_not_reserved' && prep.start_body === null,
    JSON.stringify([prep.ok, prep.cause, prep.start_body && prep.start_body.reservation_ref]));
}

end();
