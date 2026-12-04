// The way back for an attempt that did not pass (GitHub issues 26 and 16): what the check printed is kept in the Run log,
// attempts are counted, a failed check or a review that fails the change sends the issue round again under a cap, and the
// next writer is told what ended the earlier attempt. The check's output comes from code a writer wrote, so the cases also
// follow where it may go and where it must not. Each body sent to the runner is put through the runner's own validator,
// and each scan is answered by the runner's own scan, which `npm test` compiles under dist/.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();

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

const SOURCE = readFileSync(new URL('../src/issue-to-pull-request.js', import.meta.url), 'utf8');
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-04T10:52:43.597Z', replay: null };
const lineOf = (s) => s.replace(/\s+/g, ' ');
const takes = (parse) => { try { parse(); return true; } catch (e) { return e.message; } };
const sha = (c) => c.repeat(40);
const ESC = String.fromCharCode(27);

// What the runner's /identity-scan answers for a body, after its validator has taken the body.
const scanOf = (body) => {
  runnerCheck.parseIdentityScanRequest(body);
  const matcher = identity.compileTerms(body.terms);
  const findings = Object.entries(body.texts).flatMap(([name, text]) => identity.scanText(matcher, text).map((h) => ({ name, line: h.line, term_index: h.term_index })));
  const mixed = Object.entries(body.texts).flatMap(([name, text]) => identity.scanUnusualLetters(text).map((line) => ({ name, line })));
  return { statusCode: 200, body: { findings, mixed_script: mixed } };
};

// ---------------------------------------------------------------- what the check printed

const assessRun = { ok: true, cause: '', head_sha: sha('a'), summary: 'Adds the client.', verify_body: { command: ['npm', 'run', 'check'], timeout_s: 900 },
  scan_body: { terms: config.identity_terms, texts: { branch: 'issue/ROA-11-read-the-forecast', title: 'Read the forecast (ROA-11)', summary: 'Adds the client.' } } };
const verified = (body, statusCode = 200) => ({ statusCode, body: { exit_code: 1, timed_out: false, duration_ms: 6000, head_sha: sha('a'), output_truncated: false, ...body } });
const readOutput = (verify) => run(code('Read the check output'), { 'Assess run': assessRun }, verify)[0].json;
const failing = [
  '> n8n-nodes-metno@0.1.0 check',
  ESC + ']0;npm run check' + String.fromCharCode(7) + ESC + '[1m' + ESC + '[31mFAIL' + ESC + '[39m' + ESC + '[22m test/forecast.test.ts > reads the forecast',
  'AssertionError: expected 3 to be 4\r',
  'tab\there' + String.fromCharCode(0) + String.fromCharCode(8) + String.fromCharCode(0x9b) + '2Kdone' + String.fromCharCode(0x202e) + 'txet' + String.fromCharCode(0x2028) + 'end',
  ESC + '(B' + ESC + '7plain line' + ESC + '[?25h',
].join('\n');
let read = readOutput(verified({ output: failing }));
ok('the escape sequences of a terminal are taken out, colour, title and cursor alike', !read.check_output.includes(ESC) && read.check_output.includes('FAIL test/forecast.test.ts > reads the forecast')
  && !read.check_output.includes('0;npm run check') && read.check_output.includes('plain line') && !read.check_output.includes('?25h'), JSON.stringify(read.check_output));
ok('so is every control character but the line break and the tab, and every character that turns or hides text',
  !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(read.check_output) && read.check_output.includes('tab\there') && read.check_output.includes('donetxetend')
  && read.check_output.split('\n').length === 5, JSON.stringify(read.check_output));
const long = Array.from({ length: 600 }, (_, i) => 'line ' + i + ' of what the check printed').join('\n');
read = readOutput(verified({ output: long }));
ok('the end is kept, at most about 4,000 characters of it, from the start of a line', read.check_output.length <= 4000 && read.check_output.length > 3800
  && read.check_output.endsWith('line 599 of what the check printed') && read.check_output.startsWith('line '), String(read.check_output.length));
read = readOutput(verified({ output: 'x'.repeat(3999) + String.fromCharCode(0xd83d, 0xde00) + 'y'.repeat(50) }));
ok('a character cut in two at the start is left out', read.check_output.length <= 4000 && !/^[\udc00-\udfff]/.test(read.check_output), String(read.check_output.charCodeAt(0)));
ok('nothing is kept when the check passed', readOutput(verified({ exit_code: 0, output: 'all 120 tests passed' })).check_output === '');
ok('the output of a check that did not finish in time is kept', readOutput(verified({ exit_code: null, timed_out: true, output: 'still running test 7' })).check_output === 'still running test 7');
ok('nothing is kept when the runner did not check', readOutput(verified({ output: 'x' }, 500)).check_output === '' && readOutput({ error: 'no answer' }).check_output === '');
read = readOutput(verified({ output: failing }));
ok('it is scanned with the branch, the title and the summary, in a body the runner takes', read.scan_body.texts.check_output === read.check_output
  && read.scan_body.texts.branch === assessRun.scan_body.texts.branch && read.scan_body.texts.summary === 'Adds the client.' && read.scan_body.terms === config.identity_terms
  && takes(() => runnerCheck.parseIdentityScanRequest(read.scan_body)) === true);
ok('the check comes before the scan, and the scan sends what the node before it built',
  lineOf(SOURCE).includes('verifyChange.to(readTheCheckOutput).to(scanTexts).to(assessChecks)')
  && /jsonBody: expr\('\{\{ JSON\.stringify\(\$json\.scan_body\) \}\}'\)/.test(SOURCE.slice(SOURCE.indexOf("name: 'Scan texts'"), SOURCE.indexOf("name: 'Scan texts'") + 900)));

// A line of the output that names a model or a vendor, or holds a letter from outside the alphabets, is not kept, so that
// nothing the scan would stop can reach the Run log or a later writer through it.
const assessChecks = (verify, scan) => run(code('Assess checks'), { 'Verify change': verify, 'Assess run': assessRun, 'Read the check output': readOutput(verify), 'Pick one issue': { branch: 'issue/ROA-11-read-the-forecast' } }, scan)[0].json;
const named = ['FAIL test/a.test.ts', 'written by ' + config.identity_terms[0] + ' for this', 'expected 3 to be 4', 'the letter \u03b1 is here', 'done'].join('\n');
let v = verified({ output: named });
let checks = assessChecks(v, scanOf(readOutput(v).scan_body));
ok('a failed check keeps its cause, and the output without the lines the scan flagged', checks.ok === false && checks.cause === 'check_failed'
  && checks.verify_output === ['FAIL test/a.test.ts', '[line left out]', 'expected 3 to be 4', '[line left out]', 'done'].join('\n'), JSON.stringify(checks.verify_output));
ok('a name in the output does not count as one in the change', checks.cause === 'check_failed' && !checks.detail.includes('texts'));
checks = assessChecks(v, { statusCode: 502, body: {} });
ok('without the scan\'s answer none of the output is kept', checks.cause === 'check_failed' && checks.verify_output === '');
v = verified({ exit_code: 0, output: 'all passed' });
checks = assessChecks(v, scanOf(readOutput(v).scan_body));
ok('a check that passed keeps nothing', checks.ok === true && checks.verify_output === '');
const leakyRun = { ...assessRun, scan_body: { ...assessRun.scan_body, texts: { ...assessRun.scan_body.texts, summary: 'Written with ' + config.identity_terms[0] + '.' } } };
checks = run(code('Assess checks'), { 'Verify change': v, 'Assess run': leakyRun, 'Read the check output': run(code('Read the check output'), { 'Assess run': leakyRun }, v)[0].json, 'Pick one issue': { branch: 'b' } },
  scanOf(run(code('Read the check output'), { 'Assess run': leakyRun }, v)[0].json.scan_body))[0].json;
ok('a name in the summary of a change that passed is still a leak', checks.cause === 'identity_leak' && checks.detail === JSON.stringify({ texts: ['summary'] }), checks.detail);

const record = (pick, steps) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pick, 'Assess the budget': { ok: true, held: [] }, ...steps }, {}, { executionId: 900 })[0].json;
const writePick = { issue: { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'https://linear.app/x/ROA-11', updated_at: '' }, stage: 'write', branch: 'issue/ROA-11-read-the-forecast',
  tests_tag: 'tests/ROA-11/v1', tests_sha: sha('e'), replay: false, model_id: config.without_router.writer_model, pseudonym: 'Ines Calder', effort: 'medium', criteria: ['1'], run_body: { caps: config.run.caps } };
v = verified({ output: named });
const failedChecks = assessChecks(v, scanOf(readOutput(v).scan_body));
let r = record(writePick, { 'Assess run': { ...assessRun, metrics: {}, findings: '{}', harness: '{}' }, 'Note the run': { started: true, run_id: 'r1' }, 'Assess checks': failedChecks });
ok('the row of a failed check holds what the check printed', r.cause === 'check_failed' && r.row.verify_output === failedChecks.verify_output && r.row.verify_exit === 1, JSON.stringify(r.row.verify_output));
ok('and the comment on the issue holds none of it', !r.report.variables.body.includes('expected 3 to be 4'));
r = record(writePick, { 'Prepare run': { ok: false, cause: 'workspace_failed', detail: 'status 502' } });
ok('a row without a check has the column, empty', r.row.verify_output === '');
const section = RUNBOOK.slice(RUNBOOK.indexOf('## An attempt did not pass'), RUNBOOK.indexOf('## A pull request no longer merges'));
ok('the runbook says what the column holds and what is taken out of it', section.includes('`verify_output`') && section.includes('`Read the check output`') && section.includes('4,000 characters')
  && section.includes('`[line left out]`'));

end();
