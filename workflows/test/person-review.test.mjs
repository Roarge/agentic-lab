// The Person path of D-051, built under D-156 (GitHub issue 62). The look at the loop's open pull requests reads, for each
// one that is not a draft, its reviews, the files it changes and the code owners in .github/CODEOWNERS on the default
// branch. An owner's request for changes sends the issue back to Todo with its ready label and closes the pull request,
// and the next attempt starts again from the agreed tests, counts against attempts.max and is told what the review asked
// for, made plain and scanned for names. A pull request whose every changed file has an owner who approved its current
// head, a head the loop's own check passed, is merged by the workflow at that head. Nothing else merges. The reviews and
// files are answered here as GitHub answers them, and each scan by the runner's own scan, which `npm test` compiles.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodeMap, conditionOf, graphOf, paramsOf, run, sources, targets } from './lib.mjs';

const load = async (relative) => {
  try {
    return await import(new URL(relative, import.meta.url));
  } catch (e) {
    console.log('FAIL the services are not compiled, so their validators cannot be loaded: run npm test first (' + e.message + ')');
    process.exit(1);
  }
};
const runnerCheck = await load('../../services/runner/dist/src/validate.js');
const identity = await load('../../services/runner/dist/src/identity.js');

const F = 'issue-to-pull-request.js';
const counted = counter();
const { end } = counted;
// Each case is a function, so that one which throws on a node that is not there fails alone and the file goes on.
const ok = (label, held, show = () => '') => {
  let h = false;
  let s = '';
  try { h = !!held(); } catch (e) { h = false; s = 'threw: ' + e.message; }
  try { s = s || String(show()); } catch (e) { s = s || ''; }
  counted.ok(label, h, s);
};
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };
const nodes = codeNodeMap(F);
const code = (name) => { if (!nodes.has(name)) throw new Error('no Code node named ' + name); return nodes.get(name); };
const g = graphOf(F);
const has = (name) => !!g.node(name);
const params = (name) => (has(name) ? paramsOf(F, name) : {});
const nodeOf = (name) => g.node(name) || {};
const states = config.linear.states;
const READY = config.linear.label_ready;
const repo = config.target.repository;
const APP = config.target.app_login;
const tick = String.fromCharCode(96);
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-11T10:00:00.000Z', replay: null };
const HEAD = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const OLD = '9'.repeat(40);
const OWNER = 'Roarge';
const OTHER = 'docs-keeper';
const plain = (text) => typeof text === 'string' && text.length > 0 && !/[—;]/.test(text)
  && !/\b(evaluation|calibration|canary|replay|demo|benchmark|measur\w*|the owner)\b/i.test(text);

// What the runner's /identity-scan answers for a body, after its validator has taken the body.
const scanOf = (body) => {
  runnerCheck.parseIdentityScanRequest(body);
  const matcher = identity.compileTerms(body.terms);
  const findings = Object.entries(body.texts).flatMap(([name, text]) => identity.scanText(matcher, text).map((h) => ({ name, line: h.line, term_index: h.term_index })));
  const mixed = Object.entries(body.texts).flatMap(([name, text]) => identity.scanUnusualLetters(text).map((line) => ({ name, line })));
  return { statusCode: 200, body: { findings, mixed_script: mixed } };
};

// ---------------------------------------------------------------- what GitHub, Linear and the Run log give the look

const prItem = (n, extra = {}) => ({ key: 'ROA-' + n, number: n, url: 'https://github.com/' + repo + '/pull/' + n, head_ref: 'issue/ROA-' + n + '-read-the-forecast', head_sha: HEAD, draft: false, ...extra });
const readItems = (prs) => prs.map((p) => ({ none: false, known: true, all: prs, count: prs.length, count_known: true, issues_query: {}, pr: p }));
const detail = (n, extra = {}) => ({ statusCode: 200, body: { number: n, state: 'open', draft: false, mergeable: true, changed_files: 2, head: { sha: HEAD }, ...extra } });
let reviewId = 1000;
// GitHub gives each review the author's association with the repository. A collaborator of a repository owned by a user
// may push to it.
const review = (login, state, extra = {}) => ({ id: reviewId++, user: { login, type: 'User' }, state, commit_id: HEAD, body: '', submitted_at: '2026-12-11T09:00:00Z', author_association: 'COLLABORATOR', ...extra });
const reviews = (...list) => ({ statusCode: 200, body: list });
const files = (...names) => ({ statusCode: 200, body: names.map((f) => (typeof f === 'string' ? { filename: f, status: 'modified' } : f)) });
const ownersFile = (text) => ({ statusCode: 200, body: { type: 'file', encoding: 'base64', path: '.github/CODEOWNERS', content: Buffer.from(text).toString('base64').replace(/(.{60})/g, '$1\n') } });
const issueNode = (n, state = states['In Review'], labelIds = []) => ({ id: 'uuid-' + n, identifier: 'ROA-' + n, state: { id: state, type: 'started' },
  labels: { nodes: labelIds.map((id) => ({ id })), pageInfo: { hasNextPage: false } } });
const opened = (n, extra = {}) => ({ id: 500 + n, source: 'loop', stage: 'write', outcome: 'pull_request', cause: '', issue_key: 'ROA-' + n, pr_number: n,
  branch: 'issue/ROA-' + n + '-read-the-forecast', head_sha: HEAD, tests_tag: 'tests/ROA-' + n + '/v1', started_at: '2026-12-11T08:00:00.000Z', ...extra });
const TWO_OWNERS = '# Owners\n* @' + OWNER + '\n/docs/ @' + OTHER + '\n';
const lookItem = { known: true, hand_back: null, stopped: null, claim: null, default_sha: MAIN, pull_requests: [] };
// GitHub's answer on a login's permission on the repository, which Get the reviewer permissions reads for each login whose
// review could count as an owner's. A collaborator of a repository owned by a user has write.
const permission = (login, level = 'write', extra = {}) => ({ statusCode: 200, body: { permission: level, role_name: level, user: { login }, ...extra } });
const lookRan = ({ prs = [prItem(12)], details = [detail(12)], revs = [reviews(review(OWNER, 'APPROVED'))], fls = [files('nodes/Forecast.ts', 'docs/usage.md')], owners = ownersFile('* @' + OWNER + '\n'),
  written = [opened(12)], updates = [{}], reviewRows = [{}], issues = [issueNode(12)], look = lookItem } = {}) => ({
  'Parse configuration': base,
  'Read the open pull requests': readItems(prs),
  'Get each pull request': details,
  'Get the reviews': revs,
  'Get the changed files': fls,
  ...(owners === null ? {} : { 'Get the code owners': owners }),
  'Read the opened pull requests': written,
  'Read earlier updates': updates,
  'Read the review rows': reviewRows,
  'Find their issues': issues === null ? { errors: [{ message: 'x' }] } : { data: { issues: { nodes: issues } } },
  'Choose a hand-back': look,
});
// The logins Name the reviewers gives, one item each, or its one item without a login.
const nameWith = (over = {}) => attempt(() => run(code('Name the reviewers'), lookRan(over), (over.look || lookItem)).map((i) => i.json));
const namedLogins = (over) => { const n = nameWith(over); return Array.isArray(n) ? n.map((x) => x.login) : n; };
// Weigh the reviews as the look reaches it: after Name the reviewers and, for the logins it named, GitHub's answers, which
// perms gives for each login and answers, when given, replaces as a whole.
const weigh = ({ exec = 777, perms = (login) => permission(login), answers, ...over } = {}) => {
  const ran = lookRan(over);
  const named = nameWith(over);
  let input = over.look || lookItem;
  if (Array.isArray(named)) {
    ran['Name the reviewers'] = named;
    input = named;
    const asked = named.filter((n) => n.login !== null);
    if (asked.length > 0 && answers !== null) {
      ran['Get the reviewer permissions'] = answers !== undefined ? answers : asked.map((n) => perms(n.login));
      input = ran['Get the reviewer permissions'];
    }
  }
  return attempt(() => run(code('Weigh the reviews'), ran, input, { executionId: exec })[0].json);
};
// The kind of action the look chose, null for none, and 'not weighed' when the node threw or is not there, so that a case
// that expects no action does not hold for want of the node.
const kindOf = (w) => (w && typeof w === 'object' && 'person' in w ? (w.person ? w.person.kind : null) : 'not weighed');

// ---------------------------------------------------------------- the nodes and their wiring

const LOOK_CHAIN = ['Get each pull request', 'Get the reviews', 'Get the changed files', 'Get the default branch head', 'Get the code owners', 'Find their issues', 'Read earlier updates', 'Read the review rows', 'Read the stop notices', 'Choose a hand-back'];
ok('the look reads the reviews and the changed files of each pull request it looks at, the code owners once, and the review rows, before it chooses',
  () => (LOOK_CHAIN.every((n, i) => i === 0 || same(targets(F, LOOK_CHAIN[i - 1]), [n]))), () => (shown(LOOK_CHAIN.map((n) => targets(F, n)))));
const gh = (name) => nodeOf(name).credentials && nodeOf(name).credentials.githubAppApi && nodeOf(name).credentials.githubAppApi.name === 'GitHub App account';
ok('every GitHub request of the Person path goes through the GitHub App credential, and no other secret is named',
  () => (['Get the reviews', 'Get the changed files', 'Get the code owners', 'Get the reviewer permissions', 'Get the review comments', 'Merge the pull request', 'Close the sent-back pull request'].every(gh)),
  () => (shown(['Get the reviews', 'Get the changed files', 'Get the code owners', 'Get the reviewer permissions', 'Get the review comments', 'Merge the pull request', 'Close the sent-back pull request'].map((n) => nodeOf(n).credentials))));
ok('the reviews and the files are asked for once for each pull request, by its number, a page of 100', () => (nodeOf('Get the reviews').executeOnce !== true && nodeOf('Get the changed files').executeOnce !== true
  && /\/pulls\/\{\{ \$\('Read the open pull requests'\)\.all\(\)\[\$itemIndex\]\.json\.pr\.number \}\}\/reviews\?per_page=100$/.test(params('Get the reviews').url || '')
  && /\/pulls\/\{\{ \$\('Read the open pull requests'\)\.all\(\)\[\$itemIndex\]\.json\.pr\.number \}\}\/files\?per_page=100$/.test(params('Get the changed files').url || '')),
  () => (shown([params('Get the reviews').url, params('Get the changed files').url])));
ok('the code owners are read once, from .github/CODEOWNERS at the head of the default branch the look read', () => (nodeOf('Get the code owners').executeOnce === true
  && /\/contents\/\.github\/CODEOWNERS\?ref=/.test(params('Get the code owners').url || '') && /Get the default branch head/.test(params('Get the code owners').url || '')), () => (shown(params('Get the code owners').url)));
const readsAlways = (name) => nodeOf(name).type === 'n8n-nodes-base.dataTable' && nodeOf(name).alwaysOutputData === true && nodeOf(name).executeOnce === true;
ok('the review rows are read from the Run log, stage person_review, once, and always give an item', () => (readsAlways('Read the review rows') && readsAlways('Read the review rows again')
  && params('Read the review rows').dataTableId.cachedResultName === 'Run log'
  && same(params('Read the review rows').filters.conditions.map((c) => [c.keyName, c.condition, c.keyValue]), [['stage', 'eq', 'person_review']])));
ok('once the review is claimed, every row of the issue is read again, of every stage', () => (readsAlways('Read the review rows again')
  && same(params('Read the review rows again').filters.conditions.map((c) => [c.keyName, c.condition, c.keyValue]), [['issue_key', 'eq', '={{ $("Weigh the reviews").first().json.claim.issue_key }}']])),
  () => (shown(params('Read the review rows again').filters)));
ok('a look that chose no hand-back weighs the reviews, and one that chose a hand-back does not', () => (same(targets(F, 'Claim a hand-back?', 1), ['Name the reviewers']) && same(targets(F, 'Claim a hand-back?', 0), ['Claim the hand-back'])));
// The permission of each login whose review could count as an owner's is read from GitHub before the reviews are weighed.
// Name the reviewers always gives an item, and the logins go to GitHub only when there is one.
ok('the reviewers are named, their permissions read when any is named, and the reviews weighed on either path', () => (same(targets(F, 'Name the reviewers'), ['Ask for permissions?'])
  && conditionOf(F, 'Ask for permissions?') === '$json.login !== null' && same(targets(F, 'Ask for permissions?', 0), ['Get the reviewer permissions'])
  && same(targets(F, 'Ask for permissions?', 1), ['Weigh the reviews']) && same(targets(F, 'Get the reviewer permissions'), ['Weigh the reviews'])),
  () => (shown([targets(F, 'Name the reviewers'), conditionOf(F, 'Ask for permissions?'), targets(F, 'Ask for permissions?', 0), targets(F, 'Ask for permissions?', 1), targets(F, 'Get the reviewer permissions')])));
ok('the permission of each named login is read once for each item, by its login, and an error still gives the item', () => (nodeOf('Get the reviewer permissions').type === 'n8n-nodes-base.httpRequest'
  && params('Get the reviewer permissions').method === 'GET' && /\/collaborators\/\{\{ \$json\.login \}\}\/permission$/.test(params('Get the reviewer permissions').url || '')
  && nodeOf('Get the reviewer permissions').executeOnce !== true && nodeOf('Get the reviewer permissions').onError === 'continueRegularOutput'
  && params('Get the reviewer permissions').options.response.response.neverError === true && params('Get the reviewer permissions').options.response.response.fullResponse === true),
  () => (shown([params('Get the reviewer permissions'), nodeOf('Get the reviewer permissions').onError])));
ok('Weigh the reviews reads the look by name, since what reaches it is the reviewers or their permissions', () => (!code('Weigh the reviews').includes('$input') && code('Weigh the reviews').includes("$('Choose a hand-back').first().json")));
ok('nothing to act on goes on to choose an issue, and so does a claim not held, after its quiet release', () => (same(targets(F, 'Weigh the reviews'), ['Act on a review?'])
  && same(targets(F, 'Act on a review?', 1), ['Find ready issues']) && same(targets(F, 'Act on a review?', 0), ['Claim the review'])
  && same(targets(F, 'Claim the review'), ['Read the review rows again']) && same(targets(F, 'Read the review rows again'), ['Check the review claim'])
  && same(targets(F, 'Check the review claim'), ['Review claimed?']) && same(targets(F, 'Review claimed?', 1), ['Give back the review claim quietly'])
  && same(targets(F, 'Give back the review claim quietly'), ['Find ready issues']) && same(targets(F, 'Review claimed?', 0), ['Merge it?'])));
ok('a merge writes its row first, then merges, then writes what GitHub did, and gives the claim back',
  () => (same(targets(F, 'Merge it?', 0), ['Note the merge']) && same(targets(F, 'Note the merge'), ['Write the merge row']) && same(targets(F, 'Write the merge row'), ['Check the merge row'])
  && same(targets(F, 'Check the merge row'), ['Merge the pull request']) && same(targets(F, 'Merge the pull request'), ['Note what the merge did'])
  && same(targets(F, 'Note what the merge did'), ['Write what the merge did']) && same(targets(F, 'Write what the merge did'), ['Give back the review claim'])
  && same(targets(F, 'Give back the review claim'), ['Find ready issues'])));
ok('a send-back reads the review\'s comments, scans what it will keep, writes its row, moves the issue, closes the pull request, comments and writes what it did',
  () => (same(targets(F, 'Merge it?', 1), ['Get the review comments']) && same(targets(F, 'Get the review comments'), ['Compose the review request'])
  && same(targets(F, 'Compose the review request'), ['Scan the review request']) && same(targets(F, 'Scan the review request'), ['Note the send-back'])
  && same(targets(F, 'Note the send-back'), ['Write the send-back']) && same(targets(F, 'Write the send-back'), ['Check the send-back row'])
  && same(targets(F, 'Check the send-back row'), ['Move it back?']) && same(targets(F, 'Move it back?', 0), ['Send the issue back']) && same(targets(F, 'Move it back?', 1), ['Read the send-back move'])
  && same(targets(F, 'Send the issue back'), ['Read the send-back move']) && same(targets(F, 'Read the send-back move'), ['Close it now?'])
  && same(targets(F, 'Close it now?', 0), ['Close the sent-back pull request']) && same(targets(F, 'Close it now?', 1), ['Read the close'])
  && same(targets(F, 'Close the sent-back pull request'), ['Read the close']) && same(targets(F, 'Read the close'), ['Comment on the send-back now?'])
  && same(targets(F, 'Comment on the send-back now?', 0), ['Comment on the send-back']) && same(targets(F, 'Comment on the send-back now?', 1), ['Note what the send-back did'])
  && same(targets(F, 'Comment on the send-back'), ['Note what the send-back did']) && same(targets(F, 'Note what the send-back did'), ['Write what the send-back did'])
  && same(targets(F, 'Write what the send-back did'), ['Give back the review claim'])));
const take = paramsOf(F, 'Claim the hand-back');
ok('the claim of a review is a take of the control service, as the claim of a hand-back is', () => (has('Claim the review') && params('Claim the review').method === 'POST' && params('Claim the review').url === take.url
  && /Weigh the reviews/.test(params('Claim the review').jsonBody || '') && nodeOf('Claim the review').executeOnce === true && nodeOf('Claim the review').onError === 'continueRegularOutput'));
ok('both releases give back by the holder of the review\'s claim', () => (['Give back the review claim', 'Give back the review claim quietly'].every((n) => /\/slots\/release$/.test(params(n).url || '')
  && /Weigh the reviews"\)\.first\(\)\.json\.claim\.holder/.test(params(n).jsonBody || ''))));
ok('every node of the Person path has a place on the canvas in a lane of its own', () => (g.nodes.some((n) => n.type === 'n8n-nodes-base.stickyNote' && /^## Person review/.test(n.parameters.content || ''))));

// ---------------------------------------------------------------- the code owners

const ownerCase = (text, paths, approvers) => {
  const prs = [prItem(12)];
  const w = weigh({ owners: ownersFile(text), fls: [files(...paths)], details: [detail(12, { changed_files: paths.length })], revs: [reviews(...approvers.map((a) => review(a, 'APPROVED')))] });
  return kindOf(w);
};
ok('one owner for every file, who approved: merged', () => (ownerCase('* @' + OWNER, ['nodes/Forecast.ts', 'docs/usage.md'], [OWNER]) === 'merge'));
ok('the last line that matches a file names its owners, as GitHub reads the file', () => (ownerCase(TWO_OWNERS, ['nodes/Forecast.ts', 'docs/usage.md'], [OTHER]) === null
  && ownerCase(TWO_OWNERS, ['docs/usage.md'], [OTHER]) === 'merge'));
ok('a pattern with a slash inside is anchored at the top, one without matches at any depth', () => (ownerCase('* @nobody\nnodes/*.ts @' + OWNER, ['nodes/Forecast.ts'], [OWNER]) === 'merge'
  && ownerCase('* @nobody\nnodes/*.ts @' + OWNER, ['lib/nodes/Forecast.ts'], [OWNER]) === null && ownerCase('* @nobody\n*.ts @' + OWNER, ['lib/nodes/Forecast.ts'], [OWNER]) === 'merge'));
ok('docs/* owns the files in docs and not those further down, and docs/ owns all of them', () => (ownerCase('* @nobody\ndocs/* @' + OWNER, ['docs/a/b.md'], [OWNER]) === null
  && ownerCase('* @nobody\ndocs/ @' + OWNER, ['docs/a/b.md'], [OWNER]) === 'merge' && ownerCase('* @nobody\n/docs/** @' + OWNER, ['docs/a/b.md'], [OWNER]) === 'merge'
  && ownerCase('* @nobody\n**/fixtures @' + OWNER, ['test/fixtures/x.json'], [OWNER]) === 'merge'));
ok('a line without owners leaves its files with none, and a file without an owner is never covered', () => (ownerCase('* @' + OWNER + '\ndocs/', ['docs/usage.md'], [OWNER]) === null
  && ownerCase('nodes/ @' + OWNER, ['README.md'], [OWNER]) === null));
ok('a team or an address owns nothing here, so their files need a named user', () => (ownerCase('* @Roarge-org/maintainers', ['README.md'], [OWNER]) === null
  && ownerCase('* someone@example.org', ['README.md'], [OWNER]) === null && ownerCase('* @Roarge-org/maintainers @' + OWNER, ['README.md'], [OWNER]) === 'merge'));
ok('logins are compared as GitHub compares them, without regard to case', () => (ownerCase('* @roarge', ['README.md'], ['ROARGE']) === 'merge'));
ok('a file with syntax that is not read here, a negation, a range or an escape, makes nothing mergeable', () => (ownerCase('* @' + OWNER + '\n!docs/ @x', ['README.md'], [OWNER]) === null
  && ownerCase('* @' + OWNER + '\n[a-z]* @x', ['README.md'], [OWNER]) === null && ownerCase('* @' + OWNER + '\n\\#x @x', ['README.md'], [OWNER]) === null
  && ownerCase('* @' + OWNER + ' not-a-login', ['README.md'], [OWNER]) === null));
ok('a pattern that ends in **/ makes nothing mergeable', () => (ownerCase('* @' + OWNER + '\ndocs/**/ @' + OWNER, ['README.md'], [OWNER]) === null));
ok('no CODEOWNERS on the default branch, or an answer that cannot be read: nothing merges', () => (kindOf(weigh({ owners: { statusCode: 404, body: { message: 'Not Found' } } })) === null
  && kindOf(weigh({ owners: null })) === null && kindOf(weigh({ owners: { statusCode: 200, body: { type: 'file', encoding: 'base64', content: '%%%' } } })) === null));
ok('a renamed file needs an owner of its old path as well', () => (ownerCase(TWO_OWNERS, [{ filename: 'nodes/Usage.ts', previous_filename: 'docs/usage.md', status: 'renamed' }], [OWNER]) === null
  && ownerCase(TWO_OWNERS, [{ filename: 'nodes/Usage.ts', previous_filename: 'docs/usage.md', status: 'renamed' }], [OWNER, OTHER]) === 'merge'));

// ---------------------------------------------------------------- the approvals

let w = weigh({ owners: ownersFile(TWO_OWNERS), revs: [reviews(review(OWNER, 'APPROVED'))] });
ok('approvals that miss one file\'s owner do not merge', () => (kindOf(w) === null && w.claim === null), () => (shown(w)));
w = weigh({ owners: ownersFile(TWO_OWNERS), revs: [reviews(review(OWNER, 'APPROVED'), review(OTHER, 'APPROVED'))] });
ok('approvals that cover every file between them merge', () => (kindOf(w) === 'merge' && w.person.number === 12 && w.person.key === 'ROA-12' && w.person.head_sha === HEAD
  && same(w.person.merge, { sha: HEAD, merge_method: 'merge' }) && same(w.person.approved_by, [OTHER.toLowerCase(), OWNER.toLowerCase()])), () => (shown(w)));
ok('and the merge is claimed for the issue first, under the holder the execution takes its slot under', () => (w.claim !== null && w.claim.issue_key === 'ROA-12' && w.claim.stage === 'hand_back'
  && w.claim.source === 'loop' && w.claim.holder === 'e777-20261211T100000'), () => (shown(w.claim)));
w = weigh({ revs: [reviews(review(OWNER, 'APPROVED', { commit_id: OLD }))] });
ok('an approval of an earlier head does not count', () => (kindOf(w) === null), () => (shown(w)));
w = weigh({ revs: [reviews(review(OWNER, 'APPROVED'), review(OWNER, 'DISMISSED'))] });
ok('an approval that was dismissed does not count', () => (kindOf(w) === null), () => (shown(w)));
w = weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED', { commit_id: OLD }), review(OWNER, 'APPROVED'))] });
ok('an owner whose latest review approves the head counts, whatever came before', () => (kindOf(w) === 'merge'), () => (shown(w)));
w = weigh({ revs: [reviews(review(OWNER, 'APPROVED'), review(OWNER, 'COMMENTED'))] });
ok('a comment after an approval leaves the approval standing', () => (kindOf(w) === 'merge'), () => (shown(w)));
w = weigh({ revs: [reviews(review(APP, 'APPROVED', { user: { login: APP, type: 'Bot' } }))], owners: ownersFile('* @' + APP.replace('[bot]', '')) });
ok('the App\'s own review, or any account that is not a person\'s, never counts', () => (kindOf(w) === null), () => (shown(w)));
w = weigh({ revs: [reviews(review(OWNER, 'APPROVED'), review('passer-by', 'CHANGES_REQUESTED'))] });
ok('a request for changes from anyone stops the merge, and one from a person who owns nothing changed sends nothing back', () => (kindOf(w) === null), () => (shown(w)));
// GitHub counts a code owner only with write access to the repository. A review's author_association says whether its
// author is the repository's owner, a member of its organisation or a collaborator, and a login named in CODEOWNERS that
// is none of these owns nothing here: its approval covers no file and its request for changes sends nothing back.
for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', undefined]) {
  const named = { author_association: association };
  const approved = weigh({ revs: [reviews(review(OWNER, 'APPROVED', named))] });
  ok('an owner-named login whose association is ' + association + ' does not merge', () => (kindOf(approved) === null), () => (shown(approved)));
  const asked = weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED', named))] });
  ok('and does not send work back', () => (kindOf(asked) === null), () => (shown(asked)));
}
for (const association of ['COLLABORATOR', 'MEMBER', 'OWNER']) {
  const named = { author_association: association };
  ok('the same login as ' + association + ' merges', () => (kindOf(weigh({ revs: [reviews(review(OWNER, 'APPROVED', named))] })) === 'merge'));
  ok('and sends work back', () => (kindOf(weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED', named))] })) === 'send_back'));
}
// The association does not tell write from read on a repository of an organisation, so it is only the first filter. The
// permission GitHub gives for the login decides: admin, maintain or write may own a file, and anything else, or no answer
// that can be read, owns nothing.
let reviewers = namedLogins({ revs: [reviews(review(OWNER, 'APPROVED'), review(OTHER, 'CHANGES_REQUESTED', { author_association: 'MEMBER' }))] });
ok('the reviewers named are the logins whose approval of the head or request for changes could count, lowercased, oldest review first', () => (same(reviewers, [OWNER.toLowerCase(), OTHER.toLowerCase()])), () => (shown(reviewers)));
reviewers = namedLogins({ prs: [prItem(12), prItem(13)], details: [detail(12), detail(13)], revs: [reviews(review(OWNER, 'APPROVED')), reviews(review(OWNER.toUpperCase(), 'CHANGES_REQUESTED'))],
  fls: [files('a.ts', 'b.ts'), files('a.ts', 'b.ts')], written: [opened(12), opened(13)], issues: [issueNode(12), issueNode(13)] });
ok('a login is named once in a look, however many pull requests it reviewed', () => (same(reviewers, [OWNER.toLowerCase()])), () => (shown(reviewers)));
reviewers = namedLogins({ revs: [reviews(review('outsider', 'APPROVED', { author_association: 'NONE' }), review('lint-helper[bot]', 'CHANGES_REQUESTED', { user: { login: 'lint-helper[bot]', type: 'Bot' } }),
  review(APP, 'APPROVED', { user: { login: APP, type: 'User' } }), review('older', 'APPROVED', { commit_id: OLD }), review('commenter', 'COMMENTED'), review('changed-mind', 'CHANGES_REQUESTED'),
  review('changed-mind', 'DISMISSED'), review('odd_name', 'APPROVED'))] });
ok('no login is named whose review could not count: no association, a bot, the App, an approval of an older head, a comment, a dismissed review or a name GitHub would not give',
  () => (same(reviewers, [null])), () => (shown(reviewers)));
reviewers = nameWith({ revs: [reviews(...Array.from({ length: 30 }, (_, k) => review('owner-' + k, 'APPROVED')))] });
ok('at most 20 logins are named in a look, and the rest own nothing', () => (Array.isArray(reviewers) && reviewers.length === 20 && reviewers.every((n) => typeof n.login === 'string')), () => (shown(reviewers)));
reviewers = nameWith({ prs: [], details: [], revs: [], fls: [] });
ok('with nothing to name, the node still gives one item, without a login', () => (Array.isArray(reviewers) && reviewers.length === 1 && reviewers[0].login === null), () => (shown(reviewers)));
reviewers = nameWith({ details: [{ statusCode: 502, body: {} }] });
ok('nor is anyone named for a pull request GitHub did not give', () => (Array.isArray(reviewers) && reviewers.length === 1 && reviewers[0].login === null), () => (shown(reviewers)));
for (const level of ['admin', 'maintain', 'write']) {
  ok('a login GitHub gives ' + level + ' merges', () => (kindOf(weigh({ perms: (login) => permission(login, level) })) === 'merge'));
  ok('and sends work back', () => (kindOf(weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED'))], perms: (login) => permission(login, level) })) === 'send_back'));
}
for (const [label, perms] of [
  ['read', (login) => permission(login, 'read')],
  ['triage', (login) => permission(login, 'triage')],
  ['none', (login) => permission(login, 'none')],
  ['404', () => ({ statusCode: 404, body: { message: 'Not Found' } })],
  ['403', () => ({ statusCode: 403, body: { message: 'Resource not accessible by integration' } })],
  ['an error of the request', () => ({ error: { message: 'timeout' } })],
  ['an answer with no user', (login) => permission(login, 'write', { user: null })],
  ['an answer about another login', () => permission('someone-else', 'write')],
  ['a permission that is not text', (login) => permission(login, ['write'])],
]) {
  const approved = weigh({ perms });
  ok('a login whose permission is ' + label + ' does not merge', () => (kindOf(approved) === null), () => (shown(approved)));
  const asked = weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED'))], perms });
  ok('and does not send work back', () => (kindOf(asked) === null), () => (shown(asked)));
}
ok('nothing merges or is sent back when the permissions were not read at all', () => (kindOf(weigh({ answers: null })) === null
  && kindOf(weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED'))], answers: null })) === null));
ok('nor when GitHub gave fewer answers than logins were named', () => (kindOf(weigh({ owners: ownersFile(TWO_OWNERS), revs: [reviews(review(OWNER, 'APPROVED'), review(OTHER, 'APPROVED'))], answers: [permission(OWNER)] })) === null));
w = weigh({ owners: ownersFile(TWO_OWNERS), revs: [reviews(review(OWNER, 'APPROVED'), review(OTHER, 'APPROVED'))], perms: (login) => permission(login, login === OTHER.toLowerCase() ? 'read' : 'write') });
ok('a file whose only approving owner can only read leaves the pull request unmerged', () => (kindOf(w) === null), () => (shown(w)));
w = weigh({ owners: ownersFile(TWO_OWNERS), revs: [reviews(review(OWNER, 'APPROVED'), review(OTHER, 'APPROVED'))] });
ok('and with write for both it merges, which shows the case above turns on the permission', () => (kindOf(w) === 'merge'), () => (shown(w)));
w = weigh({ revs: [reviews(review(OWNER, 'APPROVED'), review(OTHER, 'CHANGES_REQUESTED'))], perms: (login) => permission(login, login === OTHER.toLowerCase() ? 'read' : 'write') });
ok('a request for changes from an owner-named login that can only read still stops the merge, and sends nothing back', () => (kindOf(w) === null), () => (shown(w)));
const mixed = weigh({ owners: ownersFile(TWO_OWNERS), revs: [reviews(review(OWNER, 'APPROVED'), review(OTHER, 'APPROVED', { author_association: 'CONTRIBUTOR' }))] });
ok('a file whose only approving owner lacks the access leaves the pull request unmerged, whatever the others approved', () => (kindOf(mixed) === null), () => (shown(mixed)));
const outsider = weigh({ revs: [reviews(review(OWNER, 'APPROVED'), review(OWNER.toLowerCase() === 'x' ? 'y' : 'someone', 'CHANGES_REQUESTED', { author_association: 'NONE' }))] });
ok('a request for changes from someone without access still stops the merge', () => (kindOf(outsider) === null), () => (shown(outsider)));
for (const [label, over] of [
  ['GitHub has not worked out whether it merges', { details: [detail(12, { mergeable: null })] }],
  ['it does not merge', { details: [detail(12, { mergeable: false })] }],
  ['it is a draft now', { details: [detail(12, { draft: true })] }],
  ['it is closed', { details: [detail(12, { state: 'closed' })] }],
  ['its head is not one the loop checked', { written: [opened(12, { head_sha: OLD })] }],
  ['the attempt that opened it at that head did not open it as a pull request of the loop', { written: [opened(12, { outcome: 'failed', cause: 'head_moved_after_review' })] }],
  ['GitHub lists more files than it says it changes', { details: [detail(12, { changed_files: 3 })] }],
  ['the list of files is a full page', { details: [detail(12, { changed_files: 100 })], fls: [files(...Array.from({ length: 100 }, (_, i) => 'f' + i))] }],
  ['the list of reviews is a full page', { revs: [reviews(...Array.from({ length: 100 }, () => review(OWNER, 'APPROVED')))] }],
  ['the reviews could not be read', { revs: [{ statusCode: 502, body: {} }] }],
  ['the Run log could not be read', { reviewRows: [{ error: 'not read' }] }],
  ['its issue is not known to Linear', { issues: [] }],
  ['the head of the default branch is not known', { look: { ...lookItem, default_sha: '' } }],
]) {
  ok('no merge when ' + label, () => (kindOf(weigh(over)) === null), () => (shown(weigh(over))));
}
// The issue's own state: one marked as ready is an attempt or a hand-back under way, and one whose labels could not be read
// is not known, so neither is merged.
ok('no merge while the issue carries the ready label', () => (kindOf(weigh({ issues: [issueNode(12, states['In Review'], [READY])] })) === null
  && kindOf(weigh({ issues: [issueNode(12, states['Todo'], [READY])] })) === null));
ok('nor when its labels could not be read in full', () => (kindOf(weigh({ issues: [{ ...issueNode(12), labels: { nodes: [], pageInfo: { hasNextPage: true } } }] })) === null
  && kindOf(weigh({ issues: [{ ...issueNode(12), labels: undefined }] })) === null));
// A request for changes from any account but the App stops the merge, a bot's among them, and only an owner's sends work back.
const botAsks = review('lint-helper[bot]', 'CHANGES_REQUESTED', { user: { login: 'lint-helper[bot]', type: 'Bot' }, author_association: 'NONE' });
ok('a bot\'s request for changes stops the merge', () => (kindOf(weigh({ revs: [reviews(review(OWNER, 'APPROVED'), botAsks)] })) === null));
ok('and sends nothing back', () => (kindOf(weigh({ revs: [reviews(botAsks)] })) === null));
ok('the App\'s own request for changes stops nothing', () => (kindOf(weigh({ revs: [reviews(review(OWNER, 'APPROVED'), review(APP, 'CHANGES_REQUESTED', { user: { login: APP, type: 'Bot' } }))] })) === 'merge'));
// An issue whose latest row of the loop hands the review of a change over, or whose takeover of that review is running, is
// left alone, as Check the review claim leaves it, so that the look does not keep choosing it.
ok('no action on an issue whose latest row hands a review over', () => (kindOf(weigh({ written: [opened(12, { outcome: 'review_due' })] })) === null
  && kindOf(weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED'))], written: [opened(12, { outcome: 'review_due' })] })) === null));
ok('nor on one whose takeover of that review is running', () => (kindOf(weigh({ written: [opened(12, { outcome: 'reviewing' })] })) === null
  && kindOf(weigh({ revs: [reviews(review(OWNER, 'CHANGES_REQUESTED'))], written: [opened(12, { outcome: 'reviewing' })] })) === null));
const updated = { id: 900, source: 'loop', stage: 'update', outcome: 'updated', cause: '', issue_key: 'ROA-12', pr_number: 12, head_sha: HEAD, base_sha: OLD };
ok('a head an update of the loop pushed and checked counts as checked', () => (kindOf(weigh({ written: [opened(12, { head_sha: OLD })], updates: [updated] })) === 'merge'
  && kindOf(weigh({ written: [opened(12, { head_sha: OLD })], updates: [{ ...updated, outcome: 'failed', cause: 'check_failed' }] })) === null));
const mergeRow = (outcome, extra = {}) => ({ id: 950 + Math.floor(Math.random() * 1000), source: 'loop', stage: 'person_review', outcome, cause: '', issue_key: 'ROA-12', pr_number: 12, base_sha: HEAD,
  person_review: JSON.stringify({ kind: 'merge' }), started_at: '2026-12-11T09:30:00.000Z', ...extra });
ok('a merge that GitHub refused is tried again for the same head, three times at most', () => (weigh({ reviewRows: [mergeRow('merging')] }).person.attempt === 2
  && kindOf(weigh({ reviewRows: [mergeRow('merging'), mergeRow('merging'), mergeRow('merging')] })) === null));
ok('one already merged is not merged again', () => (kindOf(weigh({ reviewRows: [mergeRow('merging'), mergeRow('merged')] })) === null));
w = weigh({ prs: [prItem(12), prItem(13)], details: [detail(12, { mergeable: false }), detail(13)], revs: [reviews(), reviews(review(OWNER, 'APPROVED'))],
  fls: [files('a', 'b'), files('a', 'b')], written: [opened(12), opened(13)], issues: [issueNode(12), issueNode(13)] });
ok('one action at most in a look, the oldest pull request first that has one', () => (kindOf(w) === 'merge' && w.person.number === 13), () => (shown(w)));

// ---------------------------------------------------------------- no path merges without the approval check

const triggers = g.nodes.filter((n) => /Trigger$|webhook|manualTrigger|formTrigger|evaluationTrigger/i.test(n.type)).map((n) => n.name);
const outsOf = (n) => (g.connections[n] ? g.connections[n].main : []);
const reach = (from, blocked = () => false) => {
  const seen = new Set();
  const todo = [...from];
  while (todo.length > 0) {
    const n = todo.pop();
    if (seen.has(n)) continue;
    seen.add(n);
    outsOf(n).forEach((list, output) => { if (!blocked(n, output)) for (const t of list || []) todo.push(t.node); });
  }
  return seen;
};
const merges = g.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest' && /\/merge(\?|$)/.test(String(n.parameters.url || '')) && /\/pulls\//.test(String(n.parameters.url || '')));
ok('one node in the workflow asks GitHub to merge a pull request', () => (same(merges.map((n) => n.name), ['Merge the pull request']) && params('Merge the pull request').method === 'PUT'), () => (shown(merges.map((n) => n.name))));
ok('it merges the pull request Weigh the reviews chose, at the head it judged', () => (/Weigh the reviews"\)\.first\(\)\.json\.person\.number/.test(params('Merge the pull request').url || '')
  && params('Merge the pull request').jsonBody === '={{ JSON.stringify($("Weigh the reviews").first().json.person.merge) }}'));
const all = reach(triggers);
ok('without the checks, a trigger reaches the merge', () => (all.has('Merge the pull request')));
for (const [gate, output, label] of [['Act on a review?', 0, 'the true output of Act on a review?'], ['Review claimed?', 0, 'the true output of Review claimed?'],
  ['Merge it?', 0, 'the true output of Merge it?'], ['Check the merge row', 0, 'the check that the row of the merge is in the Run log']]) {
  ok('no path from any trigger reaches the merge without passing ' + label, () => (has(gate) && !reach(triggers, (n, o) => n === gate && o === output).has('Merge the pull request')));
}
ok('every path to the merge passes Weigh the reviews, which alone sets the kind merge', () => (!reach(triggers, (n) => n === 'Weigh the reviews').has('Merge the pull request')
  && [...nodes.entries()].filter(([, c]) => /kind: 'merge'/.test(c)).map(([n]) => n).join() === 'Weigh the reviews'));
ok('Merge it? reads the kind the claim check passed on, and Act on a review? asks only whether there is one',
  () => (conditionOf(F, 'Merge it?') === '$json.person !== null && $json.person.kind === "merge"' && conditionOf(F, 'Act on a review?') === '$json.person !== null' && conditionOf(F, 'Review claimed?') === '$json.claim_held === true'),
  () => (shown([conditionOf(F, 'Merge it?'), conditionOf(F, 'Act on a review?'), conditionOf(F, 'Review claimed?')])));
const claimOf = (w0) => w0.claim;
const merging = weigh({ revs: [reviews(review(OWNER, 'APPROVED'))] });
// The look read the issue's rows of the stages write, update and person_review. Once the claim is held every row of the
// issue is read again, and a row of one of those stages that the look did not read was written since.
const LOOKED_WRITE = { ...opened(12), id: 2 };
const checkClaim = (answer, before = [{}], now = [{}], { written = [LOOKED_WRITE], updates = [{}] } = {}) => attempt(() => run(code('Check the review claim'), { 'Weigh the reviews': merging, 'Claim the review': answer,
  'Read the opened pull requests': written, 'Read earlier updates': updates, 'Read the review rows': before }, now)[0].json);
const takenAnswer = { statusCode: 200, body: { taken: true, ...claimOf(merging) } };
ok('the claim is held only when the control service took it for this holder and issue, and no row of the issue was written since the look',
  () => (checkClaim(takenAnswer).claim_held === true && checkClaim({ statusCode: 409, body: { taken: false, code: 'issue_claimed' } }).claim_held === false
  && checkClaim({ statusCode: 200, body: { ...takenAnswer.body, holder: 'e1-x' } }).claim_held === false && checkClaim({}).claim_held === false
  && checkClaim(takenAnswer, [{ id: 3 }], [{ id: 3, source: 'loop', stage: 'person_review', issue_key: 'ROA-12' }, { id: 4, source: 'loop', stage: 'person_review', issue_key: 'ROA-12' }]).claim_held === false
  && checkClaim(takenAnswer, [{ id: 3 }], [{ error: 'x' }]).claim_held === false), () => (shown(checkClaim(takenAnswer))));
const rowSince = (extra) => ({ id: 9, source: 'loop', issue_key: 'ROA-12', ...extra });
ok('a row of a write of the issue written since the look stands the claim down', () => (checkClaim(takenAnswer, [{}], [LOOKED_WRITE, rowSince({ stage: 'write', outcome: 'failed' })]).claim_held === false));
ok('and so does a row of an update of the issue', () => (checkClaim(takenAnswer, [{}], [LOOKED_WRITE, rowSince({ stage: 'update', outcome: 'handing_back' })]).claim_held === false));
ok('a row the look had read already stands nothing down, nor one of a replay', () => (checkClaim(takenAnswer, [{}], [LOOKED_WRITE]).claim_held === true
  && checkClaim(takenAnswer, [{}], [LOOKED_WRITE, rowSince({ source: 'replay', stage: 'write' })]).claim_held === true));
ok('an issue whose latest row of the loop hands a review over, or is under that review, stands the claim down', () => (checkClaim(takenAnswer, [{}], [{ ...LOOKED_WRITE, outcome: 'review_due' }]).claim_held === false
  && checkClaim(takenAnswer, [{}], [{ ...LOOKED_WRITE, outcome: 'reviewing' }]).claim_held === false));
ok('without the look\'s rows of writes or updates nothing goes on', () => (checkClaim(takenAnswer, [{}], [LOOKED_WRITE], { written: [{ error: 'x' }] }).claim_held === false
  && checkClaim(takenAnswer, [{}], [LOOKED_WRITE], { updates: [{ error: 'x' }] }).claim_held === false));
ok('and it passes on what was weighed, nothing more', () => (typeof checkClaim(takenAnswer) === 'object' && merging.person && same(checkClaim(takenAnswer).person, merging.person)));

// ---------------------------------------------------------------- the merge and its rows

const noteMerge = attempt(() => run(code('Note the merge'), { 'Parse configuration': base, 'Weigh the reviews': merging }, {}, { executionId: 777 })[0].json);
ok('the row of the merge is written before GitHub is asked, with the pull request, its head and who approved', () => (noteMerge.stage === 'person_review' && noteMerge.outcome === 'merging'
  && noteMerge.pr_number === 12 && noteMerge.base_sha === HEAD && noteMerge.merge_default_sha === MAIN && noteMerge.issue_key === 'ROA-12' && noteMerge.source === 'loop'
  && JSON.parse(noteMerge.person_review).kind === 'merge' && same(JSON.parse(noteMerge.person_review).approved_by, [OWNER.toLowerCase()]) && noteMerge.execution_id === '777'), () => (shown(noteMerge)));
const checkMergeRow = (written) => attempt(() => run(code('Check the merge row'), { 'Weigh the reviews': merging }, written)[0].json);
ok('a row the Run log did not take stops the execution before anything is merged', () => (String(checkMergeRow([{}])).startsWith('threw') && checkMergeRow([{ id: 41 }]).row_id === 41));
const didMerge = (answer) => attempt(() => run(code('Note what the merge did'), { 'Parse configuration': base, 'Weigh the reviews': merging, 'Merge the pull request': answer }, {}, { executionId: 777 })[0].json);
let r = didMerge({ statusCode: 200, body: { merged: true, sha: 'd'.repeat(40), message: 'Pull Request successfully merged' } });
ok('a merge GitHub made is written down with the commit it made', () => (r.outcome === 'merged' && r.cause === '' && r.head_sha === 'd'.repeat(40) && r.stage === 'person_review'), () => (shown(r)));
r = didMerge({ statusCode: 409, body: { message: 'Head branch was modified. Review and try the merge again.' } });
ok('a merge GitHub refused, such as for a head that moved, is written down and changes nothing else', () => (r.outcome === 'failed' && r.cause === 'merge_refused' && /409/.test(r.detail) && !/Head branch/.test(r.detail)), () => (shown(r)));

// ---------------------------------------------------------------- a request for changes

const asking = review(OWNER, 'CHANGES_REQUESTED', { body: 'Keep the cache keyed on the URL.\r\nAnd name the test after the criterion.' });
w = weigh({ revs: [reviews(review(OTHER, 'APPROVED'), asking)] });
ok('an owner\'s request for changes sends the issue back, even with an approval beside it', () => (kindOf(w) === 'send_back' && w.person.review_id === asking.id && w.person.number === 12
  && w.person.attempt === 1 && same(w.person.asked, ['move', 'close', 'comment'])), () => (shown(w)));
ok('the move is the ready label and Todo, in one request to Linear', () => (w.person.move !== null && /issueAddLabel/.test(w.person.move.query) && /issueUpdate/.test(w.person.move.query)
  && w.person.move.variables.id === 'uuid-12' && w.person.move.variables.label === READY && w.person.move.variables.state === states['Todo']));
ok('the comment on the issue says what happens, in plain words and with nothing of the review\'s text', () => (w.person.comment !== null && /commentCreate/.test(w.person.comment.query)
  && plain(w.person.comment.variables.body) && w.person.comment.variables.body.includes('https://github.com/' + repo + '/pull/12') && !w.person.comment.variables.body.includes('cache')), () => (shown(w.person.comment)));
ok('and it says that no attempt follows once the limit on attempts is reached', () => (w.person.comment.variables.body.includes('unless the limit on attempts is reached')), () => (shown(w.person.comment)));
ok('an issue a person has moved is left where it is', () => (kindOf(weigh({ revs: [reviews(asking)], issues: [issueNode(12, states['Backlog'])] })) === null
  && kindOf(weigh({ revs: [reviews(asking)], issues: [issueNode(12, states['In Progress'], [READY])] })) === null
  && kindOf(weigh({ revs: [reviews(asking)], issues: [issueNode(12, states['In Progress'])] })) === 'send_back'));
ok('without the code owners a request for changes sends nothing back either', () => (kindOf(weigh({ revs: [reviews(asking)], owners: { statusCode: 404, body: {} } })) === null));
ok('a request for changes on an earlier head still counts', () => (kindOf(weigh({ revs: [reviews({ ...asking, commit_id: OLD })] })) === 'send_back'));
const sendRow = (outcome, attemptNo, parts, extra = {}) => ({ id: 960 + attemptNo * 2 + (outcome === 'sending_back' ? 0 : 1), source: 'loop', stage: 'person_review', outcome, cause: outcome === 'failed' ? 'send_back_failed' : '',
  attempt: attemptNo, issue_key: 'ROA-12', pr_number: 12, base_sha: HEAD, hand_back_parts: JSON.stringify(parts), person_review: JSON.stringify({ kind: 'send_back', review: asking.id, by: OWNER.toLowerCase(), text: 'Keep the cache keyed on the URL.' }),
  started_at: '2026-12-11T09:3' + attemptNo + ':00.000Z', ...extra });
w = weigh({ revs: [reviews(asking)], reviewRows: [sendRow('sending_back', 1, { asked: ['move', 'close', 'comment'] }), sendRow('failed', 1, { asked: ['move', 'close', 'comment'], done: ['move'] })], issues: [issueNode(12, states['Todo'], [READY])] });
ok('a send-back whose pull request is still open is tried again for the parts not done, the same review, without moving the issue again', () => (kindOf(w) === 'send_back' && w.person.attempt === 2
  && same(w.person.asked, ['close', 'comment']) && w.person.move === null && w.person.review_id === asking.id), () => (shown(w)));
ok('and stops after three tries, leaving the pull request to a person', () => (kindOf(weigh({ revs: [reviews(asking)], issues: [issueNode(12, states['Todo'], [READY])],
  reviewRows: [1, 2, 3].flatMap((n) => [sendRow('sending_back', n, { asked: ['close'] }), sendRow('failed', n, { asked: ['close'], done: ['move'] })]) })) === null));
ok('a pull request that was sent back is never merged', () => (kindOf(weigh({ revs: [reviews(review(OWNER, 'APPROVED'))], reviewRows: [sendRow('sending_back', 1, { asked: ['move', 'close', 'comment'] })], issues: [issueNode(12, states['Todo'], [READY])] })) === 'send_back'));

// The review's text: made plain, kept within a bound, and scanned with the runner's scan before anything keeps it.
const HIDDEN = String.fromCharCode(0x202e) + String.fromCharCode(0x200b);
const named = review(OWNER, 'CHANGES_REQUESTED', { body: 'This reads like ' + config.identity_terms[0] + ' wrote it.\nKeep the cache' + HIDDEN + ' keyed on the URL.\r\nThe letter α is here.' });
const sent = weigh({ revs: [reviews(named)] });
const comments = { statusCode: 200, body: [{ id: 2, path: 'nodes/Forecast.ts', line: 40, body: 'Use the helper here.', pull_request_review_id: named.id }, { id: 1, path: 'docs/usage.md', body: 'Say why.', pull_request_review_id: named.id }] };
const composed = attempt(() => run(code('Compose the review request'), { 'Parse configuration': base, 'Weigh the reviews': sent, 'Get the review comments': comments }, comments)[0].json);
ok('the review\'s text and the comments on its lines are put together, each comment with its file and line', () => (typeof composed.text === 'string' && composed.text.startsWith('This reads like')
  && composed.text.includes('On ' + tick + 'docs/usage.md' + tick + ':\nSay why.') && composed.text.includes('On ' + tick + 'nodes/Forecast.ts' + tick + ' at line 40:\nUse the helper here.')
  && composed.text.indexOf('docs/usage.md') < composed.text.indexOf('nodes/Forecast.ts')), () => (shown(composed.text)));
ok('made plain: no character that hides or turns text, and no carriage return', () => (typeof composed.text === 'string' && !composed.text.includes(HIDDEN.charAt(0)) && !composed.text.includes(HIDDEN.charAt(1))
  && !composed.text.includes('\r') && composed.text.includes('Keep the cache keyed on the URL.')), () => (shown(composed.text)));
// A person's words reach the flow, so they are held to the words kept out of everything the flow sees, as well as the names.
const EXTRA_TERMS = ['agentic-lab', 'experiment', 'experiments', 'experimental', 'evaluation', 'evaluations', 'evaluated', 'being tested', 'benchmark', 'benchmarks', 'benchmarking', 'planted'];
ok('and put to the runner\'s scan in a body it takes, with the words kept from the flow beside the names', () => (composed.scan_body && same(composed.scan_body.terms, config.identity_terms.concat(EXTRA_TERMS)) && composed.scan_body.texts.review_request === composed.text
  && attempt(() => { runnerCheck.parseIdentityScanRequest(composed.scan_body); return true; }) === true));
ok('the scan comes from the runner, at its route', () => (params('Scan the review request').url === '={{ $("Parse configuration").first().json.config.runner.url }}/identity-scan'
  && params('Scan the review request').jsonBody === '={{ JSON.stringify($json.scan_body) }}' && nodeOf('Scan the review request').onError === 'continueRegularOutput'));
const wordy = review(OWNER, 'CHANGES_REQUESTED', { body: 'Keep the cache keyed on the URL.\nThis is part of an experiment, so be careful.\nIt is being tested by agentic-lab.\nAdd a planted value.\nThese experiments are experimental.\nIt was evaluated in two evaluations.\nThe benchmarks need benchmarking.' });
const wordySent = weigh({ revs: [reviews(wordy)] });
const wordyComposed = attempt(() => run(code('Compose the review request'), { 'Parse configuration': base, 'Weigh the reviews': wordySent, 'Get the review comments': { statusCode: 200, body: [] } }, {})[0].json);
const wordyRow = attempt(() => run(code('Note the send-back'), { 'Parse configuration': base, 'Weigh the reviews': wordySent, 'Compose the review request': wordyComposed }, scanOf(wordyComposed.scan_body), { executionId: 779 })[0].json);
const wordyKept = attempt(() => JSON.parse(wordyRow.person_review).text.split('\n'));
ok('a line of the review that names the experiment is left out', () => (same(wordyKept.slice(0, 4), ['Keep the cache keyed on the URL.', '[line left out]', '[line left out]', '[line left out]'])), () => (shown(wordyKept)));
ok('and so is a line with another form of those words', () => (same(wordyKept.slice(4), ['[line left out]', '[line left out]', '[line left out]'])), () => (shown(wordyKept)));
ok('and none of those words is in a prompt that quotes the review, so the scan of the note does not fire on its own text', () => (Object.entries(config.prompts).filter(([k]) => /person_review/.test(k))
  .every(([, t]) => !EXTRA_TERMS.some((term) => t.toLowerCase().includes(term)))));
const longReview = review(OWNER, 'CHANGES_REQUESTED', { body: Array.from({ length: 600 }, (_, i) => 'line ' + i + ' of the review').join('\n') });
const longText = attempt(() => run(code('Compose the review request'), { 'Parse configuration': base, 'Weigh the reviews': weigh({ revs: [reviews(longReview)] }), 'Get the review comments': { statusCode: 200, body: [] } }, {})[0].json.text);
ok('at most 4,000 characters are kept, from the start, cut at the end of a line', () => (typeof longText === 'string' && longText.length <= 4100 && longText.startsWith('line 0 of the review')
  && longText.endsWith('(cut at 4,000 characters)')), () => (String(longText.length)));
const noteSend = (scan) => attempt(() => run(code('Note the send-back'), { 'Parse configuration': base, 'Weigh the reviews': sent, 'Compose the review request': composed }, scan, { executionId: 778 })[0].json);
let row = noteSend(attempt(() => scanOf(composed.scan_body)));
const kept = attempt(() => JSON.parse(row.person_review).text);
ok('a line in which the scan found a name, or a letter from outside the alphabets, is left out of what is kept', () => (typeof kept === 'string'
  && kept.split('\n')[0] === '[line left out]' && kept.split('\n')[2] === '[line left out]' && kept.includes('Keep the cache keyed on the URL.') && !kept.includes(config.identity_terms[0])), () => (shown(kept)));
ok('the first row of a send-back is written before Linear is asked, with the review and what it asks for', () => (row.stage === 'person_review' && row.outcome === 'sending_back' && row.attempt === 1
  && row.pr_number === 12 && row.base_sha === HEAD && row.issue_key === 'ROA-12' && JSON.parse(row.person_review).kind === 'send_back' && JSON.parse(row.person_review).review === named.id
  && same(JSON.parse(row.hand_back_parts).asked, ['move', 'close', 'comment'])), () => (shown(row)));
row = noteSend({ statusCode: 502, body: {} });
ok('without the scan\'s answer none of the text is kept', () => (attempt(() => JSON.parse(row.person_review).text) === ''), () => (shown(row.person_review)));
const checkSendRow = (written) => attempt(() => run(code('Check the send-back row'), { 'Weigh the reviews': sent }, written)[0].json);
ok('a row the Run log did not take stops the execution before Linear is asked', () => (String(checkSendRow([{}])).startsWith('threw') && checkSendRow([{ id: 51 }]).row_id === 51));

// The order: the issue goes back to Todo with its label first, the pull request is closed only once Linear confirmed both,
// so that the report of closed pull requests finds the issue marked as ready and leaves it alone, and the comment comes last.
const OKAY = { success: true };
const moveRead = (answer, person = sent.person) => attempt(() => run(code('Read the send-back move'), { 'Weigh the reviews': { ...sent, person }, ...(answer === undefined ? {} : { 'Send the issue back': answer }) }, {})[0].json);
ok('the pull request is closed only once Linear has confirmed the label and the move', () => (moveRead({ data: { issueAddLabel: OKAY, issueUpdate: OKAY } }).close_now === true
  && moveRead({ data: { issueAddLabel: OKAY, issueUpdate: { success: false } } }).close_now === false && moveRead({ errors: [{ message: 'x' }] }).close_now === false
  && moveRead(undefined, { ...sent.person, move: null, asked: ['close', 'comment'], done_before: ['move'] }).close_now === true));
const closeRead = (closeAnswer, moveAnswer = { data: { issueAddLabel: OKAY, issueUpdate: OKAY } }) => attempt(() => run(code('Read the close'), {
  'Weigh the reviews': sent, 'Read the send-back move': moveRead(moveAnswer), ...(closeAnswer === undefined ? {} : { 'Close the sent-back pull request': closeAnswer }) }, {})[0].json);
ok('the comment goes only once the pull request is closed', () => (closeRead({ statusCode: 200, body: { state: 'closed', number: 12 } }).comment_now === true
  && closeRead({ statusCode: 422, body: {} }).comment_now === false && closeRead(undefined, { errors: [{ message: 'x' }] }).comment_now === false));
ok('the close is a PATCH of the pull request to closed, and nothing of it merges', () => (params('Close the sent-back pull request').method === 'PATCH'
  && /\/pulls\/\{\{ \$\("Weigh the reviews"\)\.first\(\)\.json\.person\.number \}\}$/.test(params('Close the sent-back pull request').url || '')
  && params('Close the sent-back pull request').jsonBody === '={{ JSON.stringify({ state: "closed" }) }}'), () => (shown(params('Close the sent-back pull request'))));
const didSend = (answers) => attempt(() => run(code('Note what the send-back did'), { 'Parse configuration': base, 'Weigh the reviews': sent, ...answers }, {}, { executionId: 778 })[0].json);
row = didSend({ 'Send the issue back': { data: { issueAddLabel: OKAY, issueUpdate: OKAY } }, 'Close the sent-back pull request': { statusCode: 200, body: { state: 'closed' } }, 'Comment on the send-back': { data: { commentCreate: OKAY } } });
ok('a send-back that did all of it ends as sent back', () => (row.outcome === 'sent_back' && row.cause === '' && same(JSON.parse(row.hand_back_parts).done, ['move', 'close', 'comment'])), () => (shown(row)));
row = didSend({ 'Send the issue back': { data: { issueAddLabel: OKAY, issueUpdate: OKAY } }, 'Close the sent-back pull request': { statusCode: 403, body: {} } });
ok('one whose close GitHub refused is failed, with what was done, for the next look', () => (row.outcome === 'failed' && row.cause === 'send_back_failed' && same(JSON.parse(row.hand_back_parts).done, ['move'])), () => (shown(row)));

// ---------------------------------------------------------------- the next attempt

// The look marks a pull request that was sent back, and an issue whose only open pull request was sent back is written again
// from its agreed tests, never brought up to date.
const chooseHandBack = (reviewRows) => attempt(() => run(code('Choose a hand-back'), {
  'Parse configuration': base, 'Read the open pull requests': readItems([prItem(12)]), 'Get each pull request': [{ statusCode: 200, body: { number: 12, state: 'open', mergeable: false, head: { sha: HEAD } } }],
  'Get the default branch head': { statusCode: 200, body: { object: { sha: MAIN } } }, 'Find their issues': { data: { issues: { nodes: [issueNode(12)] } } },
  'Read earlier updates': [{}], 'Read the review rows': reviewRows, 'Read the stop notices': [{}],
}, readItems([prItem(12)])[0])[0].json);
let look = chooseHandBack([sendRow('sending_back', 1, { asked: ['move', 'close', 'comment'] })]);
ok('a pull request that was sent back is never handed back to be brought up to date', () => (look.hand_back === null && look.pull_requests[0].sent_back === true), () => (shown(look.pull_requests)));
look = chooseHandBack([{}]);
ok('one that was not is handed back as before', () => (look.hand_back !== null && look.pull_requests[0].sent_back === false && look.review_rows_known === true), () => (shown(look.hand_back)));
look = chooseHandBack([{ error: 'x' }]);
ok('without the review rows nothing is handed back, and the look says so', () => (look.hand_back === null && look.review_rows_known === false));
const readyIssue = (n) => ({ id: 'uuid-' + n, identifier: 'ROA-' + n, number: n, title: 'Issue ' + n, description: '### 1. It works', url: 'https://linear.app/x/ROA-' + n, updatedAt: '2026-12-01T00:00:00Z',
  labels: { nodes: [] }, inverseRelations: { nodes: [] } });
const chooseIssue = (lookValue, extra = {}) => attempt(() => run(code('Choose the issue'), { 'Parse configuration': base, 'Find ready issues': { data: { ready: { nodes: [readyIssue(12)] }, busy: { nodes: [] } } },
  'Choose a hand-back': lookValue, ...extra }, { statusCode: 200, body: { limit: 1, lease_minutes: 70, state: 'ok', held: [] } }).map((i) => i.json));
const lookWith = (over) => ({ known: true, at_limit: false, count: 1, review_rows_known: true, pull_requests: [{ ...prItem(12), default_sha: MAIN, sent_back: false, ...over }] });
let chosen = chooseIssue(lookWith({ sent_back: true }));
ok('an issue whose pull request was sent back is written again, not brought up to date', () => (Array.isArray(chosen) && chosen.length === 1 && chosen[0].pull_request === null), () => (shown(chosen)));
chosen = chooseIssue(lookWith({}));
ok('one whose pull request was not is brought up to date as before', () => (chosen[0].pull_request !== null && chosen[0].pull_request.number === 12));
chosen = chooseIssue(lookWith({}), { 'Check the review claim': { claim_held: true, person: { kind: 'send_back', key: 'ROA-12', number: 12 } } });
ok('nor one this very look sent back, whose pull request the list still holds', () => (chosen[0].pull_request === null), () => (shown(chosen)));
chosen = chooseIssue({ ...lookWith({}), review_rows_known: false });
ok('without the review rows an issue with an open pull request is not taken at all', () => (Array.isArray(chosen) && chosen.length === 0), () => (shown(chosen)));

// Pick one issue counts the attempt and tells the writer.
const TAG = 'tests/ROA-12/v1';
const TESTS = 'e'.repeat(40);
const tagsOf = { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: TESTS, type: 'commit' } }] };
const planned = { id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-12', tests_tag: TAG, head_sha: TESTS, run_id: 'rplan', started_at: '2026-12-10T08:00:00.000Z' };
const wrote = { ...opened(12), id: 11, base_sha: TESTS, run_id: 'r1', review_of: null, started_at: '2026-12-10T09:00:00.000Z' };
const issue = { id: 'uuid-12', key: 'ROA-12', title: 'Read the forecast', url: 'https://linear.app/x/ROA-12', text: '### 1. It works', labels: ['Feature'], updated_at: '' };
const pickWith = (rows, cfg = config) => attempt(() => run(code('Pick one issue'), { 'Parse configuration': { ...base, config: cfg }, 'Choose the issue': { issue, pull_request: null },
  'Read the planned tests': rows }, tagsOf)[0].json);
const requested = sendRow('sending_back', 1, { asked: ['move', 'close', 'comment'] }, { started_at: '2026-12-11T09:31:00.000Z', person_review: JSON.stringify({ kind: 'send_back', review: 7, by: 'roarge', text: 'Keep the cache keyed on the URL.' }) });
const personNote = (p) => (p && Array.isArray(p.earlier_notes) ? p.earlier_notes.find((n) => n.name === 'earlier_person_review') : undefined);
let pick = pickWith([planned, wrote, requested]);
ok('a request for changes starts a counted attempt: the issue is written again, as attempt 2 at the same tests, told of the request, and may go round again under the cap',
  () => (chooseIssue(lookWith({ sent_back: true }))[0].pull_request === null && personNote(pick) !== undefined && pick.stage === 'write' && pick.attempt === 2 && pick.attempt_counted === 2 && pick.may_return === true && pick.attempts_used === false), () => (shown(pick && { stage: pick.stage, attempt: pick.attempt, counted: pick.attempt_counted })));
ok('its writer takes a branch the pull request\'s did not use', () => (pick.branch !== wrote.branch && pick.branch.startsWith('issue/ROA-12-read-the-forecast-')), () => (shown(pick.branch)));
ok('the writer is told what the review asked for, quoted from the row, and the note is scanned again with the others', () => (personNote(pick) !== undefined && personNote(pick).text.includes('Keep the cache keyed on the URL.')
  && pick.notes_scan.texts.earlier_person_review === personNote(pick).text && pick.prompts['earlier_person_review'].includes('Keep the cache keyed on the URL.')));
// The text of a review loses only the white space at its end. A regular expression written in the template literal as
// \s+$ once reached the node as s+$, which took a trailing s and left the white space.
const trailing = sendRow('sending_back', 1, { asked: ['move', 'close', 'comment'] }, { started_at: '2026-12-11T09:31:00.000Z', person_review: JSON.stringify({ kind: 'send_back', review: 7, by: 'roarge', text: 'Keep both changes  \n' }) });
const trailed = pickWith([planned, wrote, trailing]);
ok('the request is quoted with the white space at its end taken off and its last letter kept', () => (personNote(trailed) !== undefined && personNote(trailed).text.includes('Keep both changes\n-----END')
  && trailed.notes_scan.texts.earlier_person_review === personNote(trailed).text), () => (shown(personNote(trailed) && personNote(trailed).text)));
const bareRow = sendRow('sending_back', 1, { asked: ['move', 'close', 'comment'] }, { started_at: '2026-12-11T09:31:00.000Z', person_review: JSON.stringify({ kind: 'send_back', review: 7, by: 'roarge', text: 'Keep both changes' }) });
const bareEnd = pickWith([planned, wrote, bareRow]);
ok('and a request that ends in the letter s keeps it', () => (personNote(bareEnd) !== undefined && personNote(bareEnd).text.includes('Keep both changes\n-----END')), () => (shown(personNote(bareEnd) && personNote(bareEnd).text.slice(-80))));
ok('until that scan has found it clean, the task holds the note in its unshown form', () => (pick.run_body.prompt.includes(config.prompts.writer_earlier_person_review_unshown.trim())
  && !pick.run_body.prompt.includes('Keep the cache')));
ok('the note is in plain words, and says the change is not on the branch', () => (plain(config.prompts.writer_earlier_person_review) && plain(config.prompts.writer_earlier_person_review_unshown)
  && /not on your branch/.test(config.prompts.writer_earlier_person_review) && /\{\{review_text\}\}/.test(config.prompts.writer_earlier_person_review) && /\{\{marker\}\}/.test(config.prompts.writer_earlier_person_review)));
const capped = [planned, ...Array.from({ length: config.attempts.max }, (_, i) => ({ ...wrote, id: 20 + i, branch: wrote.branch + (i ? '-' + (i + 1) : ''), pr_number: i === config.attempts.max - 1 ? 12 : null,
  outcome: i === config.attempts.max - 1 ? 'pull_request' : 'failed', cause: i === config.attempts.max - 1 ? '' : 'check_failed' })), requested];
pick = pickWith(capped);
ok('a request for changes on the attempt at the cap starts no writer: the issue ends as attempts_used', () => (pick.attempts_used === true && pick.attempt === config.attempts.max + 1), () => (shown(pick && pick.attempt)));
ok('a stored configuration without the note stops a writer that would need it, before anything is held', () => (String(pickWith([planned, wrote, requested], { ...config, prompts: { ...config.prompts, writer_earlier_person_review: undefined } })).startsWith('threw')
  && typeof pickWith([planned, wrote], { ...config, prompts: { ...config.prompts, writer_earlier_person_review: undefined } }) === 'object'));
ok('a request on a pull request of other tests says nothing to this attempt', () => (personNote(pickWith([planned, { ...wrote, tests_tag: 'tests/ROA-12/v0' }, requested])) === undefined));

// ---------------------------------------------------------------- the claim, and nothing in it that gives no item

const RELEASES = ['Give back the review claim', 'Give back the review claim quietly'];
const span = reach(['Claim the review'], (n) => RELEASES.includes(n));
const endsOf = (set) => [...set].filter((n) => !RELEASES.includes(n)).flatMap((n) => {
  const count = nodeOf(n).type === 'n8n-nodes-base.if' ? 2 : 1;
  return Array.from({ length: count }, (v, i) => i).filter((i) => !(outsOf(n)[i] && outsOf(n)[i].length > 0)).map((i) => n + ' ' + i);
});
ok('every path after the claim of a review gives it back before it ends', () => (has('Claim the review') && span.has('Merge the pull request') && span.has('Write what the send-back did') && endsOf(span).length === 0), () => (shown(endsOf(span))));
ok('every HTTP request between the claim and its release goes on after a failure, so the release is reached', () => (span.size > 2 && [...span].filter((n) => nodeOf(n).type === 'n8n-nodes-base.httpRequest' && !RELEASES.includes(n))
  .every((n) => nodeOf(n).onError === 'continueRegularOutput')), () => (shown([...span].filter((n) => nodeOf(n).type === 'n8n-nodes-base.httpRequest' && nodeOf(n).onError !== 'continueRegularOutput'))));

// ---------------------------------------------------------------- the runbook

const section = RUNBOOK.indexOf('## A person reviews a pull request') >= 0 ? RUNBOOK.slice(RUNBOOK.indexOf('## A person reviews a pull request')) : '';
ok('the runbook says how a review is read and what the rows hold', () => (section.includes('`.github/CODEOWNERS`') && section.includes('`person_review`') && section.includes('`send_back_stopped`')
  && section.includes('`merge_refused`')));

end();
