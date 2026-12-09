// The files of the diff the runner gives, as Compose pull request and Check the plan read them (GitHub issue 59, D-137).
// git quotes a path that holds a byte outside ASCII, a double quote, a backslash or a control character, so its header
// reads diff --git "a/..." "b/...". Each file starts at its header whatever the header holds, a quoted path is read back
// to the text the runner gives in files, and the lines of one file are never counted for the file before it.
import { helpersOf, inlineHelpers } from '../build/graph.mjs';
import { cases as counter, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();
const helpers = helpersOf();
const diffFiles = new Function(inlineHelpers('// text.js: diffFiles\nreturn diffFiles;', helpers))();
const tick = String.fromCharCode(96);
const e = String.fromCharCode(0xe9);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const summary = (files) => files.map((f) => [f.path, f.added.length, f.deleted]);

// A diff as git writes it, by the runner's options, for files added from nothing.
const added = (header, lines) => [header, 'new file mode 100644', 'index 0000000..1111111', '--- /dev/null', '+++ ' + header.split(' ').pop(), '@@ -0,0 +1,' + lines.length + ' @@', ...lines.map((l) => '+' + l)].join('\n');
const greeting = added('diff --git a/nodes/Greeting/greeting.ts b/nodes/Greeting/greeting.ts', ['a', 'b', 'c']);
const cafe = added('diff --git "a/features/caf\\303\\251.feature" "b/features/caf\\303\\251.feature"', ['Feature: Greeting', '  Scenario: Say hello']);
const DIFF = greeting + '\n' + cafe + '\n';
const FILES = [{ status: 'A', path: 'nodes/Greeting/greeting.ts' }, { status: 'A', path: 'features/caf' + e + '.feature' }];

// ---------------------------------------------------------------- the helper

ok('the case of the issue: each file gets its own lines, and the quoted one is named as the runner names it',
  same(summary(diffFiles(DIFF, FILES.map((f) => f.path))), [['nodes/Greeting/greeting.ts', 3, 0], ['features/caf' + e + '.feature', 2, 0]]), JSON.stringify(summary(diffFiles(DIFF))));
ok('the same without the list of paths', same(summary(diffFiles(DIFF)), [['nodes/Greeting/greeting.ts', 3, 0], ['features/caf' + e + '.feature', 2, 0]]));
ok('the added lines are kept as written, without the plus', same(diffFiles(DIFF)[1].added, ['Feature: Greeting', '  Scenario: Say hello']));
// Headers and the paths the runner lists for them. git wrote all but the last two for files with these names on 9 December
// 2026. The last two, with one side quoted, are the form a rename would take, which the runner does not ask for.
const quoted = [
  ['"a/odd/back\\\\slash.ts" "b/odd/back\\\\slash.ts"', 'odd/back\\x5cslash.ts'],
  ['"a/odd/latin\\3511.ts" "b/odd/latin\\3511.ts"', 'odd/latin\\xe91.ts'],
  ['"a/odd/with\\"quote.ts" "b/odd/with\\"quote.ts"', 'odd/with"quote.ts'],
  ['"a/odd/tab\\there.ts" "b/odd/tab\\there.ts"', 'odd/tab' + String.fromCharCode(9) + 'here.ts'],
  ['"a/odd/bad\\357\\277\\275.ts" "b/odd/bad\\357\\277\\275.ts"', 'odd/bad\\xef\\xbf\\xbd.ts'],
  ['a/odd/a b.ts b/odd/a b.ts', 'odd/a b.ts'],
  ['a/odd/x b/y.ts b/odd/x b/y.ts', 'odd/x b/y.ts'],
  ['a/old.ts "b/new' + '\\303\\251.ts"', 'new' + e + '.ts'],
  ['"a/old\\303\\251.ts" b/new.ts', 'new.ts'],
];
for (const [header, path] of quoted) {
  const got = diffFiles(added('diff --git ' + header, ['x']));
  ok('the header ' + header + ' names ' + JSON.stringify(path), got.length === 1 && got[0].path === path && got[0].added.length === 1, JSON.stringify(got));
}
const unread = ['diff --git', 'diff --git "a/open', 'diff --git "a/x" "b/y', 'diff --git "a/x\\q" "b/x\\q"', 'diff --git "a/x" "c/x"', 'diff --git a/x c/x', 'diff --git "a/x""b/x"'];
for (const header of unread) {
  const got = diffFiles(greeting + '\n' + header + '\n@@ -0,0 +1 @@\n+z\n');
  ok('a header that cannot be read still ends the file before it: ' + header, same(summary(got), [['nodes/Greeting/greeting.ts', 3, 0], [null, 1, 0]]), JSON.stringify(summary(got)));
}
ok('a path the runner did not list counts as not read', same(summary(diffFiles(DIFF, ['nodes/Greeting/greeting.ts'])), [['nodes/Greeting/greeting.ts', 3, 0], [null, 2, 0]]));
ok('the header lines before the first hunk are not counted, and the lines of a hunk are, whatever they start with',
  same(summary(diffFiles('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-+old\n+++new\n context\n@@ -9 +9 @@\n--x\n')), [['x', 1, 2]]));
ok('nothing before the first header is counted, and an empty diff has no file', diffFiles('+a\n-b\n').length === 0 && diffFiles('').length === 0);

// ---------------------------------------------------------------- Compose pull request

const pick = {
  issue: { key: 'ROA-11', title: 'Greet.', url: 'https://linear.app/x/ROA-11' },
  pr_title: 'Greet (ROA-11)', required_check: 'check', default_branch: 'main', branch: 'issue/ROA-11-greet', tests_tag: 'tests/ROA-11/v1', run_body: { caps: { max_turns: 60 } }, replay: false,
};
const passed = { note: 'A review of the change against the issue passed, with 0 comments.', review: { made: true, outcome: 'pass', findings: [], comments: 0, downgraded: 0 } };
const compose = (diff, files) => run(code('Compose pull request'), {
  'Pick one issue': pick,
  'Assess run': { metrics: { files_changed: files.length, lines_added: 5, lines_deleted: 0, turns: 10 }, harness: '{}', summary: 'Greets.' },
  'Assess checks': { verify_exit: 0, verify_ms: 5000 }, 'Check push': { sha: '5'.repeat(40) }, 'Read CI': { conclusion: 'success' },
  'Assess the review': passed, 'Get the change for review': { statusCode: 200, body: { diff, files } },
}, {})[0].json.pull_request.body;
const look = (body) => { const from = body.indexOf('### Where to look first'); return body.slice(from, body.indexOf('\n#', from + 5)); };
let body = compose(DIFF, FILES);
ok('Where to look first credits greeting.ts with its own 3 lines and lists the quoted file with its 2',
  look(body).includes('1. ' + tick + 'nodes/Greeting/greeting.ts' + tick + ': 3 lines added, 0 deleted') && look(body).includes('2. ' + tick + 'features/caf' + e + '.feature' + tick + ': 2 lines added, 0 deleted'), look(body));
ok('the folders count the quoted file too', body.includes('1 under ' + tick + 'nodes/' + tick) && body.includes('1 under ' + tick + 'features/' + tick), body.slice(0, 600));
const ownTest = added('diff --git "a/test/steps/caf\\303\\251.test.mts" "b/test/steps/caf\\303\\251.test.mts"', ['it()']);
body = compose(greeting + '\n' + ownTest + '\n', [FILES[0], { status: 'A', path: 'test/steps/caf' + e + '.test.mts' }]);
ok('a test file of the author\'s own with a quoted name is counted under What is not settled', body.includes('The change adds or edits 1 test file of its own'), body);

// ---------------------------------------------------------------- Check the plan

const B = 'b'.repeat(40);
const checkPlan = (criteria, diff, files) => run(code('Check the plan'), {
  'Pick one issue': { stage: 'plan', issue: { key: 'ROA-11' }, tag_next: 'tests/ROA-11/v1' }, 'Assess run': { ok: true, head_sha: B, final_message: '{}' },
  'Validate the plan': { statusCode: 200, body: { valid: true, value: { criteria } } },
}, { statusCode: 200, body: { diff, files, head: B } })[0].json;
const planDiff = added('diff --git a/test/acceptance/ROA-11/a.feature b/test/acceptance/ROA-11/a.feature', ['Feature: A', '  Scenario: First'])
  + '\n' + added('diff --git "a/test/acceptance/ROA-11/caf\\303\\251.feature" "b/test/acceptance/ROA-11/caf\\303\\251.feature"', ['Feature: B', '  Scenario: Second'])
  + '\n' + added('diff --git a/test/acceptance/ROA-11/c.feature b/test/acceptance/ROA-11/c.feature', ['Feature: C', '  Scenario: Third']) + '\n';
const planFiles = ['a', 'caf' + e, 'c'].map((n) => ({ status: 'A', path: 'test/acceptance/ROA-11/' + n + '.feature' }));
const test = (file, name) => ({ id: '1', tests: [{ file: 'test/acceptance/ROA-11/' + file, name }] });
let checked = checkPlan([test('a.feature', 'Second')], planDiff, planFiles);
ok('a scenario in a quoted file is no longer found under the file before it', checked.ok === false && checked.cause === 'plan_tests_missing', JSON.stringify(checked));
checked = checkPlan([test('a.feature', 'First'), test('c.feature', 'Third')], planDiff, planFiles);
ok('the files on either side of a quoted file keep their own scenarios', checked.ok === true, JSON.stringify(checked));

end();
