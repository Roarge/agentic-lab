// What Linear is told when a pull request of the loop is merged or closed without a merge, in the workflow "Report
// closed pull requests" (D-142).
import { cases as counter, codeNodes, conditionOf, graphOf, missingEdges, paramsOf, run } from './lib.mjs';

const FILE = 'report-closed-pull-requests.js';
const code = codeNodes(FILE);
const { ok, end } = counter();

const STATES = { Backlog: 'st-backlog', Todo: 'st-todo', 'In Progress': 'st-progress', 'In Review': 'st-review', Done: 'st-done', Canceled: 'st-canceled' };
const config = {
  target: { repository: 'Owner/node', default_branch: 'main', branch_prefix: 'issue/', app_login: 'node-app[bot]' },
  linear: { team_id: 'team-1', team_key: 'ABC', label_ready: 'lb-ready', states: STATES },
  control: { url: 'http://control-api:8091' },
};
const parsed = { config };
const ago = (days) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
const SHA = 'a'.repeat(40);
const pr = (n, key, more = {}) => ({ number: n, state: 'closed', closed_at: ago(1), merged_at: null, merge_commit_sha: SHA, user: { login: 'node-app[bot]' }, head: { ref: 'issue/' + key + '-thing', repo: { full_name: 'Owner/node' } }, base: { ref: 'main' }, ...more });
const row = (n, key) => ({ id: n, source: 'loop', stage: 'write', pr_number: n, branch: 'issue/' + key + '-thing', issue_key: key });

// ------------------------------------------------------------ the configuration

let threw = '';
try { run(code('Parse configuration'), {}, [{ value: JSON.stringify(config) }]); } catch (e) { threw = e.message; }
ok('a full configuration is taken', threw === '');
for (const [label, c] of [['no target', { ...config, target: {} }], ['no app account', { ...config, target: { ...config.target, app_login: '' } }], ['no Done state', { ...config, linear: { ...config.linear, states: { Backlog: 'b', 'In Progress': 'p' } } }], ['no control', { ...config, control: null }]]) {
  threw = '';
  try { run(code('Parse configuration'), {}, [{ value: JSON.stringify(c) }]); } catch (e) { threw = e.message; }
  ok('a configuration with ' + label + ' stops the workflow', threw !== '');
}

// ------------------------------------------------------------ which pull requests are looked at

const pick = (list, rows, status = 200, reviewRows = [{}]) => run(code('Pick the closed pull requests'), { 'Parse configuration': parsed, 'List closed pull requests': { statusCode: status, body: list },
  'Read the review rows': reviewRows }, rows)[0].json;
let p = pick([pr(5, 'ABC-1', { merged_at: ago(1) }), pr(6, 'ABC-2')], [row(5, 'ABC-1'), row(6, 'ABC-2')]);
ok('a merged and a closed pull request of the loop are both taken', p.none === false && p.closed.length === 2 && p.closed[0].merged === true && p.closed[1].merged === false, JSON.stringify(p.closed));
ok('the merge is linked by its commit, built from the configured repository', p.closed[0].merge_url === 'https://github.com/Owner/node/commit/' + SHA && p.closed[0].url === 'https://github.com/Owner/node/pull/5' && p.closed[1].merge_url === '');
ok('the query names the issues by number and the outcome labels by name', JSON.stringify(p.query.variables.numbers) === '[1,2]' && p.query.variables.names.join('|') === 'Held for a person|Closed unmerged|Failed' && p.query.variables.team === 'team-1');
p = pick([pr(5, 'ABC-1', { user: { login: 'someone' } })], [row(5, 'ABC-1')]);
ok('a pull request another account opened is not the loop\'s', p.none === true);
p = pick([pr(5, 'ABC-1')], [row(5, 'ABC-9')]);
ok('a pull request without the row that opened it is not the loop\'s', p.none === true);
p = pick([pr(5, 'ABC-1', { head: { ref: 'issue/ABC-1-thing', repo: { full_name: 'Fork/node' } } })], [row(5, 'ABC-1')]);
ok('a pull request from another repository is not the loop\'s', p.none === true);
p = pick([pr(5, 'ABC-1', { base: { ref: 'other' } })], [row(5, 'ABC-1')]);
ok('a pull request against another branch is not looked at', p.none === true);
p = pick([pr(5, 'ABC-1', { closed_at: ago(8) })], [row(5, 'ABC-1')]);
ok('a pull request closed more than seven days ago is not looked at', p.none === true);
p = pick([pr(5, 'ABC-1')], [row(5, 'ABC-1'), row(9, 'ABC-1')]);
ok('a pull request that a later one of the loop replaced is not looked at', p.none === true);
p = pick([pr(5, 'ABC-1', { state: 'open' })], [row(5, 'ABC-1')]);
ok('an open pull request is not looked at', p.none === true);
p = pick([pr(5, 'ABC-1', { merged_at: ago(1), merge_commit_sha: 'not a sha' })], [row(5, 'ABC-1')]);
ok('a merge without a commit that reads as one is reported without the link', p.closed[0].merged === true && p.closed[0].merge_url === '');
p = pick([], [], 500);
ok('a list GitHub did not give is nothing to look at', p.none === true && p.why.includes('status 500'));
p = pick([pr(5, 'ABC-1')], [{ error: 'unreadable' }]);
ok('a Run log that cannot be read is nothing to look at', p.none === true && p.why.includes('Run log'));
// A pull request that a person's request for changes sent back was closed by the loop, which moved its issue to Todo with
// the ready label first (D-156). Its issue may end without a later pull request, at the cap on attempts or after a check
// that failed, and it is then not this closed pull request that says what became of it.
const sending = (n, key, extra = {}) => ({ id: 900 + n, source: 'loop', stage: 'person_review', outcome: 'sending_back', issue_key: key, pr_number: n, ...extra });
p = pick([pr(5, 'ABC-1')], [row(5, 'ABC-1')], 200, [sending(5, 'ABC-1')]);
ok('a pull request that a request for changes sent back is not looked at', p.none === true, JSON.stringify(p));
p = pick([pr(5, 'ABC-1')], [row(5, 'ABC-1')], 200, [sending(5, 'ABC-1', { outcome: 'merging' }), sending(4, 'ABC-1'), sending(5, 'ABC-2')]);
ok('a row of another pull request, another issue or a merge does not keep one out', p.none === false && p.closed.length === 1, JSON.stringify(p));
p = pick([pr(5, 'ABC-1')], [row(5, 'ABC-1')], 200, [{ error: 'unreadable' }]);
ok('a Run log whose rows of reviews cannot be read is nothing to look at', p.none === true && p.why === 'the Run log could not be read', JSON.stringify(p));
p = pick(Array.from({ length: 30 }, (_, i) => pr(i + 1, 'ABC-' + (i + 1))), Array.from({ length: 30 }, (_, i) => row(i + 1, 'ABC-' + (i + 1))));
ok('at most 25 are looked at in one go', p.closed.length === 25);

// ------------------------------------------------------------ what each issue is told

const closedOf = (list) => ({ closed: list });
const labels = [{ id: 'lb-held', name: 'Held for a person', team: { id: 'team-1' } }, { id: 'lb-closed', name: 'Closed unmerged', team: null }, { id: 'lb-failed', name: 'Failed', team: { id: 'team-1' } }];
const issue = (key, more = {}) => ({ id: 'id-' + key, identifier: key, state: { id: 'st-review', type: 'started' }, labels: { nodes: [] }, comments: { nodes: [] }, ...more });
const plan = (closed, issues, outcome = labels) => run(code('Plan the reports'), { 'Parse configuration': parsed, 'Pick the closed pull requests': closedOf(closed) }, [{ data: { issues: { nodes: issues }, outcome: { nodes: outcome } } }]).map((i) => i.json);
const merged = { key: 'ABC-1', number: 5, url: 'https://github.com/Owner/node/pull/5', merged: true, merge_url: 'https://github.com/Owner/node/commit/' + SHA };
const unmerged = { key: 'ABC-2', number: 6, url: 'https://github.com/Owner/node/pull/6', merged: false, merge_url: '' };
let r = plan([merged], [issue('ABC-1', { labels: { nodes: [{ id: 'lb-held' }, { id: 'lb-other' }] } })]);
ok('a merged pull request moves its issue to Done and takes an outcome label off', r.length === 1 && r[0].move.variables.state === 'st-done' && r[0].move.variables.off0 === 'lb-held' && !('off1' in r[0].move.variables) && !r[0].move.query.includes('issueAddLabel'), JSON.stringify(r[0].move));
ok('its comment links the pull request and the merge', r[0].comment.variables.body === 'The pull request https://github.com/Owner/node/pull/5 was merged as https://github.com/Owner/node/commit/' + SHA + '. The issue is done.' && r[0].comment.variables.id === 'id-ABC-1');
r = plan([merged], [issue('ABC-1', { labels: { nodes: [{ id: 'lb-ready' }] } })]);
ok('a merged pull request takes the ready label off as well', r[0].move.variables.off0 === 'lb-ready');
r = plan([unmerged], [issue('ABC-2', { labels: { nodes: [{ id: 'lb-failed' }] } })]);
ok('a pull request closed without a merge moves its issue to the backlog, takes the other outcome label off and puts Closed unmerged on', r.length === 1 && r[0].move.variables.state === 'st-backlog' && r[0].move.variables.off0 === 'lb-failed' && r[0].move.variables.on === 'lb-closed' && r[0].move.query.includes('on: issueAddLabel(id: $id, labelId: $on)'), JSON.stringify(r[0].move));
ok('its comment says what became of it and how to try again', r[0].comment.variables.body.startsWith('The pull request https://github.com/Owner/node/pull/6 was closed without a merge. The issue is back in the backlog') && r[0].comment.variables.body.includes('puts the ready label back') && r[0].comment.variables.body.includes('Closed unmerged'));
r = plan([unmerged], [issue('ABC-2')], labels.filter((l) => l.name !== 'Closed unmerged'));
ok('without the label in Linear the issue is still moved and told, and no label is asked for', r.length === 1 && !r[0].move.query.includes('issueAddLabel') && !r[0].comment.variables.body.includes('Closed unmerged'));
r = plan([unmerged], [issue('ABC-2')], [{ id: 'lb-x', name: 'Closed unmerged', team: { id: 'team-2' } }]);
ok('a label of another team is not used', r.length === 1 && !r[0].move.query.includes('issueAddLabel'));
r = plan([unmerged], [issue('ABC-2', { labels: { nodes: [{ id: 'lb-closed' }] } })]);
ok('a label already on is not put on again', r.length === 1 && !r[0].move.query.includes('issueAddLabel') && !('off0' in r[0].move.variables));
r = plan([unmerged], [issue('ABC-2', { labels: { nodes: [{ id: 'lb-ready' }] } })]);
ok('a closed pull request whose issue has the ready label back is left alone', r.length === 1 && r[0].none === true);
r = plan([unmerged], [issue('ABC-2', { state: { id: 'st-done', type: 'completed' } })]);
ok('a closed pull request whose issue is done is left alone', r[0].none === true);
r = plan([merged, unmerged], [issue('ABC-1', { state: { id: 'st-progress', type: 'started' } }), issue('ABC-2', { state: { id: 'st-canceled', type: 'canceled' } })]);
ok('an issue in progress or cancelled is left alone', r.length === 1 && r[0].none === true);
r = plan([merged], [issue('ABC-1', { comments: { nodes: [{ body: 'Pull request: https://github.com/Owner/node/pull/5' }, { body: 'The pull request https://github.com/Owner/node/pull/5 was merged as x.' }] } })]);
ok('an issue that was told already is not told again', r[0].none === true);
r = plan([merged], [issue('ABC-1', { comments: { nodes: [{ body: 'The pull request https://github.com/Owner/node/pull/50 was merged.' }] } })]);
ok('a comment about another pull request does not count', r.length === 1 && r[0].none === false);
r = plan([merged], []);
ok('an issue Linear does not have is passed over', r[0].none === true);
r = run(code('Plan the reports'), { 'Parse configuration': parsed, 'Pick the closed pull requests': closedOf([merged]) }, [{ errors: [{ message: 'x' }] }]).map((i) => i.json);
ok('a query Linear refused reports nothing', r[0].none === true && r[0].why.includes('Linear'));

// ------------------------------------------------------------ a comment only after the move

const two = plan([merged, unmerged], [issue('ABC-1'), issue('ABC-2')]);
const comments = run(code('Plan the comments'), { 'Plan the reports': two }, [{ data: { issueUpdate: { success: true } } }, { data: { issueUpdate: { success: true }, on: { success: false } } }]).map((i) => i.json);
ok('a comment goes only where Linear confirmed every part of the move', comments.length === 1 && comments[0].key === 'ABC-1');
const none = run(code('Plan the comments'), { 'Plan the reports': two }, [{ errors: [{}] }, {}]).map((i) => i.json);
ok('no confirmed move, no comment', none.length === 1 && none[0].none === true);

// ------------------------------------------------------------ the wiring

ok('the nodes are wired in order, and nothing goes on while the loop is stopped', missingEdges(FILE, [
  ['Every five minutes', 0, 'Read configuration'],
  ['Read configuration', 0, 'Parse configuration'],
  ['Parse configuration', 0, 'Read the stop switch'],
  ['Read the stop switch', 0, 'Loop stopped?'],
  ['Loop stopped?', 1, 'List closed pull requests'],
  ['List closed pull requests', 0, 'Read the review rows'],
  ['Read the review rows', 0, 'Read the opened pull requests'],
  ['Read the opened pull requests', 0, 'Pick the closed pull requests'],
  ['Pick the closed pull requests', 0, 'Any closed?'],
  ['Any closed?', 0, 'Find their issues'],
  ['Find their issues', 0, 'Plan the reports'],
  ['Plan the reports', 0, 'Anything to report?'],
  ['Anything to report?', 0, 'Move the issues'],
  ['Move the issues', 0, 'Plan the comments'],
  ['Plan the comments', 0, 'Any to comment?'],
  ['Any to comment?', 0, 'Comment on the issues'],
]) === '');
{
  const reads = graphOf(FILE).node('Read the review rows') || {};
  const conds = reads.parameters && reads.parameters.filters ? reads.parameters.filters.conditions.map((c) => [c.keyName, c.condition, c.keyValue]) : [];
  ok('the rows of persons\' reviews are read once from the Run log, always with an item, and a table that cannot be read stops nothing', reads.type === 'n8n-nodes-base.dataTable'
    && reads.alwaysOutputData === true && reads.executeOnce === true && reads.onError === 'continueRegularOutput' && reads.parameters.dataTableId.value === 'p135MvJsoH33dj3t'
    && JSON.stringify(conds) === JSON.stringify([['source', 'eq', 'loop'], ['stage', 'eq', 'person_review']]), JSON.stringify(conds));
}
ok('the stopped loop leads nowhere', missingEdges(FILE, [['Loop stopped?', 0, 'List closed pull requests']]) !== '');
ok('the IF nodes test what their names say', conditionOf(FILE, 'Any closed?') === '$json.none !== true' && conditionOf(FILE, 'Anything to report?') === '$json.none !== true' && conditionOf(FILE, 'Any to comment?') === '$json.none !== true');
ok('the move is sent before the comment, each as its own request', paramsOf(FILE, 'Move the issues').jsonBody === '={{ JSON.stringify($json.move) }}' && paramsOf(FILE, 'Comment on the issues').jsonBody === '={{ JSON.stringify($json.comment) }}');
end();
