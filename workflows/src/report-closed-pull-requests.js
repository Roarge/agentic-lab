// Source of the n8n workflow "Report closed pull requests" (D-142). Every five
// minutes it looks at the loop's pull requests that were merged or closed in
// the last seven days, and tells Linear what became of each issue: a merged
// pull request moves its issue to Done with a comment that links the merge,
// and one closed without a merge moves its issue to the backlog without the
// ready label, with the label "Closed unmerged" and a comment. A pull request
// is the loop's only when the account in target.app_login opened it and the
// Run log holds the attempt that opened it, as for the look at open pull
// requests in the loop (D-063).
//
// Each issue is told once. The comment is what says it was told, so it is
// asked for only after Linear has confirmed the move, and an issue whose
// comment is there is left alone. An issue the loop is at work on, In
// Progress, is left for a later look, and so is a closed pull request whose
// issue a person has put back with the ready label, or which a later pull
// request of the loop has replaced, or which a person's request for changes
// sent back (D-156). Nothing is done while the loop is
// stopped.
import { workflow, newCredential, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const everyFiveMinutes = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.3,
  config: { name: 'Every five minutes', parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] } } }
});

const readConfiguration = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read configuration',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'KdqeuJdfTzCn26uy', cachedResultName: 'Loop configuration' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'name', condition: 'eq', keyValue: 'loop' }] },
      returnAll: false,
      limit: 1
    }
  }
});

const parseConfiguration = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse configuration',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A stored configuration without what this workflow reads stops it here, before anything is asked.
const config = JSON.parse($input.first().json.value);
const t = config.target || {};
const l = config.linear || {};
const states = l.states || {};
if (typeof t.repository !== 'string' || typeof t.default_branch !== 'string' || typeof t.branch_prefix !== 'string' || typeof t.app_login !== 'string' || t.app_login === '') throw new Error('the configuration has no target');
if (typeof l.team_id !== 'string' || typeof l.team_key !== 'string' || typeof l.label_ready !== 'string' || !['Backlog', 'In Progress', 'Done'].every((s) => typeof states[s] === 'string')) throw new Error('the configuration has no linear section');
if (!config.control || typeof config.control.url !== 'string') throw new Error('the configuration has no control.url');
return [{ json: { config } }];`
    }
  }
});

// The stop switch of the control service. A loop that is stopped tells Linear nothing either. A switch that does not
// answer stops nothing here, since nothing is spent.
const readTheStopSwitch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the stop switch',
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/stop'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const loopStopped = ifElse({
  version: 2.2,
  config: {
    name: 'Loop stopped?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.statusCode === 200 && $json.body !== null && typeof $json.body === "object" && $json.body.stopped === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The latest hundred closed pull requests against the default branch. Seven days of the loop's fit in that many.
const listClosedPullRequests = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'List closed pull requests',
    credentials: { githubAppApi: newCredential('GitHub App account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('https://api.github.com/repos/{{ $("Parse configuration").first().json.config.target.repository }}/pulls?state=closed&base={{ encodeURIComponent($("Parse configuration").first().json.config.target.default_branch) }}&sort=updated&direction=desc&per_page=100'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

// The rows of the loop's attempts at writing. A pull request is the loop's only when one of them opened it.
const readTheOpenedPullRequests = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the opened pull requests',
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'source', condition: 'eq', keyValue: 'loop' },
        { keyName: 'stage', condition: 'eq', keyValue: 'write' }
      ] },
      returnAll: true
    }
  }
});

// The rows of persons' reviews (D-156). A pull request that a request for changes sent back was closed by the loop after
// it moved the issue back to Todo with the ready label, and what becomes of the issue is said by its later attempts.
const readTheReviewRows = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the review rows',
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'source', condition: 'eq', keyValue: 'loop' },
        { keyName: 'stage', condition: 'eq', keyValue: 'person_review' }
      ] },
      returnAll: true
    }
  }
});

const pickTheClosedPullRequests = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Pick the closed pull requests',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// The loop's pull requests that were merged or closed in the last seven days, at most one for each issue: the latest the
// loop opened for it. Nothing of a pull request's own text is kept, since anyone who may write to the repository can change it.
const DAYS = 7;
const config = $('Parse configuration').first().json.config;
const res = $('List closed pull requests').first().json;
const nothing = (why) => [{ json: { none: true, why, closed: [] } }];
if (res.statusCode !== 200 || !Array.isArray(res.body)) return nothing('GitHub did not list the closed pull requests: status ' + res.statusCode);
const rows = $input.all().map((i) => i.json || {});
if (rows.some((r) => r.error !== undefined)) return nothing('the Run log could not be read');
// A pull request that a person's request for changes sent back is never reported: the loop closed it itself, after it had
// moved the issue back for another attempt, and that attempt, or the cap on attempts, says what became of the issue.
const reviewRows = ran('Read the review rows') ? $('Read the review rows').all().map((i) => i.json || {}) : null;
if (reviewRows === null || reviewRows.some((r) => r.error !== undefined)) return nothing('the Run log could not be read');
const sentBack = new Set(reviewRows.filter((r) => r.source === 'loop' && r.stage === 'person_review' && r.outcome === 'sending_back').map((r) => r.issue_key + '#' + Number(r.pr_number)));
const opened = rows.filter((r) => r.source === 'loop' && r.stage === 'write' && r.pr_number !== null && r.pr_number !== undefined && r.pr_number !== '' && Number(r.pr_number) > 0);
// The latest pull request the loop opened for each issue.
const latest = new Map();
for (const r of opened) if (!latest.has(r.issue_key) || Number(r.pr_number) > latest.get(r.issue_key)) latest.set(r.issue_key, Number(r.pr_number));
const esc = (t) => String(t).replace(/[.*+?^$(){}|[\\]\\\\]/g, '\\\\$&');
const pattern = new RegExp('^' + esc(config.target.branch_prefix + config.linear.team_key) + '-([0-9]{1,6})(?:-|$)');
const repo = String(config.target.repository).toLowerCase();
const app = config.target.app_login.toLowerCase();
const since = Date.now() - DAYS * 24 * 3600 * 1000;
const closed = [];
for (const p of res.body) {
  if (!p || typeof p !== 'object' || p.state !== 'closed' || !p.head || !p.base || !p.user) continue;
  if (!p.head.repo || String(p.head.repo.full_name || '').toLowerCase() !== repo || p.base.ref !== config.target.default_branch) continue;
  if (String(p.user.login || '').toLowerCase() !== app || typeof p.head.ref !== 'string' || !Number.isSafeInteger(p.number) || p.number < 1) continue;
  const at = Date.parse(p.closed_at);
  if (!Number.isFinite(at) || at < since) continue;
  const hit = pattern.exec(p.head.ref);
  if (!hit) continue;
  const key = config.linear.team_key + '-' + Number(hit[1]);
  if (!opened.some((r) => Number(r.pr_number) === p.number && r.branch === p.head.ref && r.issue_key === key)) continue;
  // A pull request that a later one of the loop replaced says nothing more about its issue.
  if (latest.get(key) !== p.number) continue;
  if (sentBack.has(key + '#' + p.number)) continue;
  const merged = typeof p.merged_at === 'string' && p.merged_at !== '';
  const sha = typeof p.merge_commit_sha === 'string' && new RegExp('^[0-9a-f]{40}$').test(p.merge_commit_sha) ? p.merge_commit_sha : '';
  closed.push({
    key,
    number: p.number,
    // Built from the configured repository and the number. GitHub's html_url is a field of its answer and is not taken.
    url: 'https://github.com/' + config.target.repository + '/pull/' + p.number,
    merged,
    merge_url: merged && sha !== '' ? 'https://github.com/' + config.target.repository + '/commit/' + sha : '',
  });
}
if (closed.length === 0) return nothing('');
// At most 25 in one look, the latest first, so that the query stays well inside what Linear allows. The rest wait for the next.
closed.splice(25);
const numbers = [...new Set(closed.map((p) => Number(p.key.split('-')[1])))];
const query = {
  query: 'query Closed($team: ID!, $numbers: [Float!], $names: [String!]) {'
    + ' issues(first: 25, filter: { team: { id: { eq: $team } }, number: { in: $numbers } }) { nodes { id identifier state { id type } labels(first: 50) { nodes { id name } } comments(first: 50) { nodes { body } } } }'
    + ' outcome: issueLabels(first: 50, filter: { name: { in: $names } }) { nodes { id name team { id } } } }',
  variables: { team: config.linear.team_id, numbers, names: ['Held for a person', 'Closed unmerged', 'Failed'] },
};
return [{ json: { none: false, why: '', closed, query } }];`
    }
  }
});

const anyClosed = ifElse({
  version: 2.2,
  config: {
    name: 'Any closed?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const findTheirIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Find their issues',
    credentials: { linearApi: newCredential('Linear account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.query) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const planTheReports = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the reports',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// What each issue is told, and the move that comes first. The comment is said only once the move is confirmed, and an
// issue that has its comment already is not told again. The outcome labels are found by name, and one that does not exist
// in Linear is simply not put on.
const config = $('Parse configuration').first().json.config;
const states = config.linear.states;
const closed = $('Pick the closed pull requests').first().json.closed;
const res = $input.first().json || {};
const data = !res.errors && res.data && typeof res.data === 'object' ? res.data : null;
if (data === null || !data.issues || !Array.isArray(data.issues.nodes)) return [{ json: { none: true, why: 'Linear did not answer the query' } }];
const NAMES = { held: 'Held for a person', closed: 'Closed unmerged', failed: 'Failed' };
const found = data.outcome && Array.isArray(data.outcome.nodes) ? data.outcome.nodes.filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string') : [];
// A label of the team comes before a label of the whole workspace with the same name.
const labelOf = (name) => {
  const own = found.find((l) => l.name === name && l.team && l.team.id === config.linear.team_id);
  const any = found.find((l) => l.name === name && !l.team);
  return own ? own.id : (any ? any.id : '');
};
const ids = Object.fromEntries(Object.entries(NAMES).map(([k, n]) => [k, labelOf(n)]));
const outcomeIds = Object.values(ids).filter((id) => id !== '');
const tick = String.fromCharCode(96);
const out = [];
for (const p of closed) {
  const issue = data.issues.nodes.find((i) => i && i.identifier === p.key);
  if (!issue || !issue.state || typeof issue.id !== 'string') continue;
  const merged = 'The pull request ' + p.url + ' was merged';
  const unmerged = 'The pull request ' + p.url + ' was closed without a merge';
  const said = (issue.comments && Array.isArray(issue.comments.nodes) ? issue.comments.nodes : []).some((c) => c && typeof c.body === 'string' && (c.body.startsWith(merged) || c.body.startsWith(unmerged)));
  if (said) continue;
  // An issue the loop is at work on is left for a later look, and so is one a person has cancelled.
  if (issue.state.id === states['In Progress'] || issue.state.type === 'canceled') continue;
  const on = (issue.labels && Array.isArray(issue.labels.nodes) ? issue.labels.nodes : []).map((l) => l && l.id).filter((id) => typeof id === 'string');
  const ready = on.includes(config.linear.label_ready);
  let state;
  let add = '';
  let body;
  if (p.merged) {
    state = states['Done'];
    body = merged + (p.merge_url !== '' ? ' as ' + p.merge_url : '') + '. The issue is done.';
  } else {
    // A person who put the ready label back wants another attempt, and an issue that is done stays done.
    if (ready || issue.state.type === 'completed') continue;
    state = states['Backlog'];
    add = ids.closed;
    body = unmerged + '. The issue is back in the backlog and is no longer marked as ready. A person decides whether the work is still wanted, and puts the ready label back for another attempt.'
      + (add === '' ? '' : ' The label ' + tick + NAMES.closed + tick + ' says what became of it.');
  }
  const off = on.filter((id) => (outcomeIds.includes(id) && id !== add) || (p.merged && id === config.linear.label_ready));
  const decl = ['$id: String!', '$state: String!'];
  const fields = ['issueUpdate(id: $id, input: { stateId: $state }) { success }'];
  const variables = { id: issue.id, state };
  off.forEach((id, i) => { decl.push('$off' + i + ': String!'); fields.push('off' + i + ': issueRemoveLabel(id: $id, labelId: $off' + i + ') { success }'); variables['off' + i] = id; });
  if (add !== '' && !on.includes(add)) { decl.push('$on: String!'); fields.push('on: issueAddLabel(id: $id, labelId: $on) { success }'); variables.on = add; }
  out.push({ none: false, key: p.key, number: p.number, merged: p.merged, move: { query: 'mutation Move(' + decl.join(', ') + ') { ' + fields.join(' ') + ' }', variables }, comment: { query: 'mutation Say($id: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } }', variables: { id: issue.id, body } } });
}
if (out.length === 0) return [{ json: { none: true, why: '' } }];
return out.map((o) => ({ json: o }));`
    }
  }
});

const anythingToReport = ifElse({
  version: 2.2,
  config: {
    name: 'Anything to report?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const moveTheIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Move the issues',
    credentials: { linearApi: newCredential('Linear account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.move) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const planTheComments = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the comments',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A comment goes only where Linear confirmed every part of the move. The next look tries the others again.
const planned = $('Plan the reports').all().map((i) => i.json);
const answers = $input.all().map((i) => i.json || {});
const out = [];
planned.forEach((p, i) => {
  const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
  const data = !a.errors && a.data && typeof a.data === 'object' ? a.data : null;
  if (data !== null && Object.keys(data).length > 0 && Object.values(data).every((v) => v && v.success === true)) out.push({ none: false, key: p.key, comment: p.comment });
});
if (out.length === 0) return [{ json: { none: true } }];
return out.map((o) => ({ json: o }));`
    }
  }
});

const anyToComment = ifElse({
  version: 2.2,
  config: {
    name: 'Any to comment?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const commentOnTheIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Comment on the issues',
    credentials: { linearApi: newCredential('Linear account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.comment) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

export default workflow('report-closed-pull-requests', 'Report closed pull requests', { executionOrder: 'v1' })
  .add(everyFiveMinutes)
  .to(readConfiguration)
  .to(parseConfiguration)
  .to(readTheStopSwitch)
  .to(loopStopped.onFalse(listClosedPullRequests
    .to(readTheReviewRows)
    .to(readTheOpenedPullRequests)
    .to(pickTheClosedPullRequests)
    .to(anyClosed.onTrue(findTheirIssues
      .to(planTheReports)
      .to(anythingToReport.onTrue(moveTheIssues
        .to(planTheComments)
        .to(anyToComment.onTrue(commentOnTheIssues))))))));
