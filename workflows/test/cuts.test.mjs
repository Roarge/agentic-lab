// A text is cut between two characters wherever a workflow cuts one (GitHub issue 60, third round). A path may now hold a
// character outside the first plane of Unicode, which JavaScript writes as a pair of code units, and a cut between the two
// leaves half a character, which GitHub, Linear, the Run log and a model's API take badly. Every cut from the start of a
// text goes through cut, which steps back one unit when it would keep the first of a pair without the second. The cuts that
// do not are of lists, or of text that is ASCII by the way it is made, and each is named here with the reason. A cut from the
// end of a text drops a second half that it leaves at the start.
import { readdirSync } from 'node:fs';
import { cases as counter, codeNodeMap, run } from './lib.mjs';
import { helpersOf } from '../build/graph.mjs';

const { ok, end } = counter();
// cut itself, as workflows/src/lib/text.js gives it to a node. Its behaviour, and that each node holds it as the module
// has it, are in text.test.mjs.
const CUT = 'const cut = ' + helpersOf().get('cut').body;

// Each snippet holds one cut that does not go through cut, with the reason.
const ALLOWED = {
  'all.filter((p) => !p.draft).slice(0, 50)': 'a list of pull requests',
  'list.slice(0, -1)': 'a list of words, all but the last',
  'what.slice(0, -1)': 'a list of words, all but the last',
  'head.slice(0, 12)': 'a commit hash from GitHub',
  'String(headCheck.head).slice(0, 12)': 'a commit hash from GitHub',
  'String(headCheck.reviewed).slice(0, 12)': 'a commit hash the runner checked',
  'defaultSha.slice(0, 12)': 'a commit hash from GitHub',
  'h.head_sha.slice(0, 12)': 'a commit hash from GitHub',
  'h.default_sha.slice(0, 12)': 'a commit hash from GitHub',
  "replace(/^-+|-+$/g, '').slice(0, 48)": 'a branch name of letters, digits and hyphens',
  ".padEnd(16, 'x').slice(0, 16)": 'a marker of letters and digits',
  "String(base.started_at).replace(/[^0-9T]/g, '').slice(0, 15)": 'digits and T',
  "startedAt.replace(/[^0-9T]/g, '').slice(0, 15)": 'digits and T',
  "[...new Set(mine.map((x) => x.model))].join('/').slice(0, 100)": 'model ids of the configuration',
  "refused.concat(away).join(', ').slice(0, 300)": 'provider names of the configuration, figures and status codes',
  'toISOString().slice(0, 7)': 'a date',
  'toISOString().slice(0, 16)': 'a date',
  'r.gate_hash.slice(0, 64)': 'compared with a hash, never shown',
  'weighed.policy_sha256.slice(0, 12)': 'a hash checked as 64 hexadecimal digits',
  'latest.gate_hash.slice(0, 64)': 'compared with a hash, never shown',
  'released.policy_sha256.slice(0, 12)': 'a hash checked as 64 hexadecimal digits',
  "x !== ''))].slice(0, 10)": 'a list of rules',
  '(Array.isArray(v.reasons) ? v.reasons : []).map(String).slice(0, 20)': 'a list of reasons',
  'JSON.stringify(refusedPaths.slice(0, 20))': 'a list of paths',
  'body.base_sha.slice(0, 12)': 'a commit hash checked as one',
  "b.reasons.map(word).filter((r) => r !== '').slice(0, 10)": 'a list of reasons checked as lower-case words',
  '(Array.isArray(list) ? list : []).slice(0, 20)': 'a list of tests, each of which is cut as a whole',
  "String(pick.tests_sha || 'no commit').slice(0, 12)": 'a commit hash from GitHub',
  "String(pick.start_sha || 'no commit').slice(0, 12)": 'a commit hash checked as one in Parse configuration',
  'run.answer_checks.slice(0, 3)': 'a list of checks',
  '.test(r)).slice(0, 20)': 'a list of rule names',
  '(Array.isArray(run.findings) ? run.findings : []).slice(0, 20)': 'a list of findings',
  'diff.slice(0, n)': 'a diff measured in bytes, cut at a line below',
  "diff.slice(0, diff.lastIndexOf('\\n', n) + 1)": 'a diff cut at the end of a line',
  'byFile.slice(0, 5)': 'a list of files',
  '(a < b ? -1 : 1)).slice(0, 6)': 'a list of folders',
  '(a.path < b.path ? -1 : 1)).slice(0, 5)': 'a list of files',
  'push.sha.slice(0, 7)': 'a commit hash from the runner',
  'pick.tests_sha.slice(0, 12)': 'a commit hash from GitHub',
  'list.slice(0, 10)': 'a list of paths',
  'rows.slice(0, MOST)': 'a list of notices, each passed whole',
  'longer.slice(longer.length - short.length)': 'the last lines of a list of lines, compared whole (D-138)',
  'String(row.head_sha).slice(0, 12)': 'a commit hash from the runner',
  "test(modelId) ? modelId.slice(0, 100)": 'a model id checked as letters, digits and . / _ -',
  'reason: text.slice(0, 480)': 'batch names and issue keys',
  "missed.join(', ')).slice(0, 480)": 'a batch name and issue keys',
  // From the end, with a second half left at the start dropped on the next line.
  '[...named].sort().slice(0, MOST)': 'at most 20 logins, a list and not a text',
  'text.slice(text.length - most)': 'cut from the end',
  'output.slice(output.length - 4000)': 'cut from the end',
  'verifyOutput.slice(verifyOutput.length - most)': 'cut from the end',
};
const used = new Set();
const sources = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'));
ok('every workflow source is read', sources.length >= 5 && sources.includes('issue-to-pull-request.js'), sources.join(', '));
for (const file of sources) {
  for (const [name, code] of codeNodeMap(file)) {
    const own = code.split(CUT).join('');
    let rest = own;
    for (const snippet of Object.keys(ALLOWED)) if (rest.includes(snippet)) { used.add(snippet); rest = rest.split(snippet).join(''); }
    const left = rest.split('\n').filter((l) => l.includes('.slice(0, ') || /\.slice\([^)]*length -/.test(l) || /\.substr(ing)?\(/.test(l));
    ok(file + ', ' + name + ': every cut of a text goes through cut', left.length === 0, left.map((l) => l.trim().slice(0, 160)).join(' | '));
    if (/\bcut\(/.test(own)) ok(file + ', ' + name + ': a node that cuts holds cut', code.includes(CUT));
  }
}
ok('every reason given here is still needed', Object.keys(ALLOWED).every((s) => used.has(s)), Object.keys(ALLOWED).filter((s) => !used.has(s)).join(' | '));

const emoji = String.fromCodePoint(0x1f600);

// A few of the cuts through the nodes that write to GitHub, Linear, the Run log or a notice.
const main = codeNodeMap('issue-to-pull-request.js');
const failedRun = 'x'.repeat(299) + emoji + 'y'.repeat(50);
const reviewError = run(main.get('Assess the review'), { 'Parse configuration': { config: {} },
  'Pick one issue': { issue: { key: 'ROA-11' } }, 'Compose the review': { wanted: true, cause: '', detail: '', skipped: '', reviewer: { model: 'm', effort: 'high' }, started_ms: Date.now() },
  'Note the review run': { started: true, run_id: 'r1' }, 'Get the review run': { statusCode: 200, body: { status: 'failed', error: failedRun } } }, {})[0].json;
ok('the detail of a review run that failed is cut between two characters', reviewError.cause === 'review_error' && reviewError.detail.isWellFormed() && reviewError.detail.length === 299, reviewError.detail.length + '');
const failed = run(codeNodeMap('when-the-loop-fails.js').get('Describe the failure'), {}, [{ execution: { id: 5, error: { message: 'x'.repeat(299) + emoji } }, workflow: { name: 'W' } }])[0].json;
ok('the notice of a failed execution cuts its message between two characters', failed.text.isWellFormed() && failed.text.includes('x'.repeat(299)), failed.text.slice(-60));

end();
