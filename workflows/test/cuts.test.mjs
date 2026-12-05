// A text is cut between two characters wherever a workflow cuts one (GitHub issue 60, third round). A path may now hold a
// character outside the first plane of Unicode, which JavaScript writes as a pair of code units, and a cut between the two
// leaves half a character, which GitHub, Linear, the Run log and a model's API take badly. Every cut from the start of a
// text goes through cut, which steps back one unit when it would keep the first of a pair without the second. The cuts that
// do not are of lists, or of text that is ASCII by the way it is made, and each is named here with the reason. A cut from the
// end of a text drops a second half that it leaves at the start.
import { readdirSync } from 'node:fs';
import { cases as counter, codeNodeMap, run } from './lib.mjs';

const { ok, end } = counter();
const CUT = 'const cut = (t, n) => { const s = String(t); const c = s.charCodeAt(n - 1); return s.slice(0, s.length > n && c >= 55296 && c <= 56319 ? n - 1 : n); };';

// Each snippet holds one cut that does not go through cut, with the reason.
const ALLOWED = {
  'all.filter((p) => !p.draft).slice(0, 50)': 'a list of pull requests',
  'list.slice(0, -1)': 'a list of words, all but the last',
  'what.slice(0, -1)': 'a list of words, all but the last',
  'head.slice(0, 12)': 'a commit hash from GitHub',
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
  "String(pick.tests_sha || 'no commit').slice(0, 12)": 'a commit hash from GitHub',
  'run.answer_checks.slice(0, 3)': 'a list of checks',
  '.test(r)).slice(0, 20)': 'a list of rule names',
  'scan.body.findings.slice(0, 20)': 'a list of findings',
  'scan.body.mixed_script.slice(0, 20)': 'a list of findings',
  'byFile.slice(0, 5)': 'a list of files',
  '(a < b ? -1 : 1)).slice(0, 6)': 'a list of folders',
  '(a.path < b.path ? -1 : 1)).slice(0, 5)': 'a list of files',
  'push.sha.slice(0, 7)': 'a commit hash from the runner',
  'pick.tests_sha.slice(0, 12)': 'a commit hash from GitHub',
  'list.slice(0, 10)': 'a list of paths',
  'String(row.head_sha).slice(0, 12)': 'a commit hash from the runner',
  "test(modelId) ? modelId.slice(0, 100)": 'a model id checked as letters, digits and . / _ -',
  'reason: text.slice(0, 480)': 'batch names and issue keys',
  "missed.join(', ')).slice(0, 480)": 'a batch name and issue keys',
  // From the end, with a second half left at the start dropped on the next line.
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
    if (/\bcut\(/.test(own.replace(/const cut = /, ''))) ok(file + ', ' + name + ': cut is the one helper, word for word', code.includes(CUT) && code.split('const cut = ').length === 2);
  }
}
ok('every reason given here is still needed', Object.keys(ALLOWED).every((s) => used.has(s)), Object.keys(ALLOWED).filter((s) => !used.has(s)).join(' | '));

// The helper itself.
const cut = new Function('return ' + CUT.slice('const cut = '.length, -1))();
const emoji = String.fromCodePoint(0x1f600);
ok('a text no longer than the length is kept whole', cut('abc', 3) === 'abc' && cut('abc', 5) === 'abc' && cut('ab' + emoji, 4) === 'ab' + emoji && cut(12, 5) === '12');
ok('a cut that would split a pair steps back before it', cut('ab' + emoji + 'c', 3) === 'ab' && cut('ab' + emoji + 'c', 4) === 'ab' + emoji && cut(emoji + emoji, 3) === emoji);
ok('a cut never leaves half a character', Array.from({ length: 12 }, (x, n) => cut(('a' + emoji).repeat(5), n + 1)).every((t) => t.isWellFormed()));

// A few of the cuts through the nodes that write to GitHub, Linear, the Run log or a notice.
const main = codeNodeMap('issue-to-pull-request.js');
const said = 'x'.repeat(188) + emoji + 'y'.repeat(50);
const reviewError = run(main.get('Assess the review'), { 'Parse configuration': { config: { models: { m: { prices: { input: 1, cache_read: 1, cache_write_5m: 1, cache_write_1h: 1, output: 1 } } } } },
  'Pick one issue': { issue: { key: 'ROA-11' } }, 'Compose the review': { wanted: true, cause: '', detail: '', skipped: '', reviewer: { model: 'm', effort: 'high' }, started_ms: Date.now() },
  'Scan the review request': { statusCode: 200, body: { findings: [], mixed_script: [] } }, 'Ask the reviewer': { error: said } }, {})[0].json;
ok('the detail of a review that got no answer is cut between two characters', reviewError.cause === 'review_error' && reviewError.detail.isWellFormed() && reviewError.detail.length === 199, reviewError.detail.length + '');
const failed = run(codeNodeMap('when-the-loop-fails.js').get('Describe the failure'), {}, [{ execution: { id: 5, error: { message: 'x'.repeat(299) + emoji } }, workflow: { name: 'W' } }])[0].json;
ok('the notice of a failed execution cuts its message between two characters', failed.text.isWellFormed() && failed.text.includes('x'.repeat(299)), failed.text.slice(-60));

end();
