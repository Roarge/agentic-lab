// The body of a pull request follows the pr skill of the node's repository: Summary, Evidence and Merge Danger (D-091,
// GitHub issue 76). The author's summary ends with a sketch and a merge danger in a fixed form. Compose pull request
// takes each part only when it keeps to the form, shows the sketch as code that nothing in it can close, and leaves a part
// that does not keep to it in the author's notes, quoted as before.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();
const tick = String.fromCharCode(96);
const fence = tick.repeat(3);
const sha = (c) => c.repeat(40);

const pick = {
  issue: { key: 'ROA-11', title: 'Read the forecast.', url: 'https://linear.app/x/ROA-11' },
  pr_title: 'Read the forecast (ROA-11)', required_check: 'check', default_branch: 'main', branch: 'issue/ROA-11-read-the-forecast',
  tests_tag: 'tests/ROA-11/v1', run_body: { caps: { max_turns: 60 } }, replay: false,
};
const change = { statusCode: 200, body: { diff: 'diff --git a/nodes/MetNorwayWeather/cache.ts b/nodes/MetNorwayWeather/cache.ts\n@@ -0,0 +1,2 @@\n+a\n+b\n' } };
const passed = { note: 'A review of the change against the issue passed, with 0 comments.', review: { made: true, outcome: 'pass', findings: [], comments: 0, downgraded: 0 } };
const compose = (summary, { verify = 0, review = passed, tag = pick.tests_tag } = {}) => run(code('Compose pull request'), {
  'Pick one issue': { ...pick, tests_tag: tag },
  'Assess run': { metrics: { files_changed: 1, lines_added: 2, lines_deleted: 0, turns: 10 }, harness: '{}', summary },
  'Assess checks': { verify_exit: verify, verify_ms: 5000 }, 'Check push': { sha: sha('5') }, 'Read CI': { conclusion: 'success' },
  'Assess the review': review, 'Get the change for review': change,
}, {})[0].json.pull_request;

const SKETCH = ['sendWithCache', '  readStore', '+  addIfModifiedSince', '  send'];
const handOver = (sketch = SKETCH, kind = 'diff', danger = ['Door: two-way', 'Reverting restores the old requests.', 'Blast radius: caching', 'A stale forecast for one hour.']) => [
  'Adds a store of the last response.', '', '### Verification', '', 'npm run check passed.', '', '### Sketch', '', fence + kind, ...sketch, fence, '', '### Merge danger', '', ...danger, '',
].join('\n');
const sectionOf = (body, name) => { const from = body.indexOf('## ' + name + '\n'); const next = body.indexOf('\n## ', from + 3); return from < 0 ? '' : body.slice(from, next < 0 ? body.length : next); };

// The three sections, in the order of the skill, and the author's notes last.
let body = compose(handOver()).body;
const heads = body.split('\n').filter((l) => /^## /.test(l));
ok('the body has Summary, Evidence and Merge Danger, in that order, and the author\'s notes last', JSON.stringify(heads) === JSON.stringify(['## Summary', '## Evidence', '## Merge Danger', '## Notes from the author']), JSON.stringify(heads));
ok('the sketch is under Summary as the author\'s, in a fence of its kind', sectionOf(body, 'Summary').includes('The author\'s sketch of the change, which has not been checked:\n\n' + fence + 'diff\n' + SKETCH.join('\n') + '\n' + fence + '\n'), sectionOf(body, 'Summary'));
ok('the merge danger is under Merge Danger as the author judged it, with its two lines made plain', sectionOf(body, 'Merge Danger').includes('As the author judged it, which has not been checked:\n\n**Door:** two-way\n\nReverting restores the old requests.\n\n**Blast Radius:** caching\n\nA stale forecast for one hour.'), sectionOf(body, 'Merge Danger'));
ok('what is not settled stays, under Merge Danger', sectionOf(body, 'Merge Danger').includes('### What is not settled\n\n- The checks ran without network'));
const notes = sectionOf(body, 'Notes from the author');
ok('the notes quote the rest of the summary and not the two parts again', notes.includes('> Adds a store of the last response.') && notes.includes('> \\### Verification') && !notes.includes('Sketch') && !notes.includes('Door') && !notes.includes('readStore'), notes);
ok('the review and its findings sit under Evidence', sectionOf(body, 'Evidence').includes('### Review\n\nA review of the change against the issue passed'));

// The writer puts the points it found outside the issue under a heading of their own before the sketch (D-147). The sketch and
// the merge danger are still found, and the points stay in the author's notes, quoted and made inert.
const found = ['Adds a store of the last response.', '', '### Found outside the issue', '', '- `README.md`: the port is wrong, see https://example.com', '- ROA-99 names a field the API dropped.', '',
  '### Sketch', '', fence + 'diff', ...SKETCH, fence, '', '### Merge danger', '', 'Door: two-way', 'Blast radius: caching', ''].join('\n');
body = compose(found).body;
ok('with the found section before them, the sketch and the merge danger are still found', sectionOf(body, 'Summary').includes(fence + 'diff\n' + SKETCH.join('\n') + '\n' + fence)
  && sectionOf(body, 'Merge Danger').includes('**Door:** two-way') && sectionOf(body, 'Merge Danger').includes('**Blast Radius:** caching'), body);
const foundNotes = sectionOf(body, 'Notes from the author');
ok('and the found section stays in the author\'s notes, quoted and made inert', foundNotes.includes('> \\### Found outside the issue') && foundNotes.includes('> - ' + tick + 'README.md' + tick + ': the port is wrong, see https: //example.com')
  && foundNotes.includes('ROA- 99') && !foundNotes.includes('readStore'), foundNotes);

// Evidence comes from what was run.
ok('the agreed tests are shown with their tag, as passing within the check when the check passed', sectionOf(body, 'Evidence').includes('| Acceptance tests agreed before the change was written, at tag ' + tick + 'tests/ROA-11/v1' + tick + ', which the author could not change | passed, as part of ' + tick + 'npm run check' + tick + ' |'));
ok('and as not all passing when it did not', compose(handOver(), { verify: 1 }).body.includes('| not all passed, see ' + tick + 'npm run check' + tick + ' |'));
ok('and not at all without a tag', !compose(handOver(), { tag: '' }).body.includes('Acceptance tests agreed'));

// Either part may be missing, or not keep to its form, and the other still counts.
const without = compose('Adds a store.').body;
ok('a summary without the parts: both are said to be missing and the summary is quoted whole', without.includes('The author gave no sketch of the change.') && without.includes('The author did not say how dangerous the change is to merge.')
  && sectionOf(without, 'Notes from the author').includes('> Adds a store.'));
ok('no summary at all is said', compose('').body.includes('The author left no summary.'));
ok('a summary of the two parts alone leaves nothing to quote', compose(['### Sketch', fence + 'text', 'a', fence, '### Merge danger', 'Door: one-way', 'Blast radius: all'].join('\n')).body.includes('The author left nothing beyond the parts above.'));
const refusedSketch = (lines, kind = 'text') => {
  const b = compose(handOver(lines, kind)).body;
  return b.includes('The author\'s sketch did not keep to the form of one fenced block of at most 40 lines, so it is left in the author\'s notes.') && b.includes('**Door:** two-way')
    && sectionOf(b, 'Notes from the author').includes('> ### Sketch') === false && sectionOf(b, 'Notes from the author').includes('Sketch');
};
ok('a sketch of 41 lines is refused, and one of 40 taken', refusedSketch(Array.from({ length: 41 }, (x, i) => 'line ' + i)) && !refusedSketch(Array.from({ length: 40 }, (x, i) => 'line ' + i)));
ok('a sketch marked as another language is refused', refusedSketch(['const a = 1;'], 'ts'));
ok('a sketch with a character that hides or turns text is refused', refusedSketch(['a' + String.fromCharCode(0x202e) + 'b']) && refusedSketch(['a' + String.fromCharCode(0x200b)]));
ok('a sketch naming another issue of the team is refused, and one naming its own issue is taken', refusedSketch(['closes ROA-12']) && !refusedSketch(['for ROA-11']));
ok('a sketch with a line over 200 characters is refused', refusedSketch(['x'.repeat(201)]) && !refusedSketch(['x'.repeat(200)]));
ok('an empty sketch is refused', refusedSketch(['', '  ']));
const unclosed = compose(['### Sketch', fence + 'text', 'a', '### Merge danger', 'Door: one-way', 'Blast radius: all'].join('\n')).body;
ok('a sketch whose fence is not closed is refused', unclosed.includes('The author\'s sketch did not keep to the form'), unclosed);

// Nothing in a sketch can close its block or become Markdown.
const nasty = ['a ' + tick.repeat(5) + ' b', '<script>x</script> @roar [x](https://e.example/y)', '## Merge Danger', '~~~'];
body = compose(handOver(nasty)).body;
const opened = body.indexOf(tick.repeat(6) + 'diff');
const closed = body.indexOf('\n' + tick.repeat(6) + '\n', opened);
ok('a sketch with backticks in it is fenced by more of them than any run in it', opened > 0 && closed > opened && body.slice(opened, closed).split('\n').length === nasty.length + 1, body.slice(opened - 10, closed + 10));
const outside = (body.slice(0, opened) + body.slice(closed)).split('\n').filter((l) => /^## /.test(l));
ok('and the heading inside it stays inside the fence, so the sections outside it are the four', body.indexOf('\n## Merge Danger\n') > opened && body.indexOf('\n## Merge Danger\n') < closed
  && JSON.stringify(outside) === JSON.stringify(['## Summary', '## Evidence', '## Merge Danger', '## Notes from the author']), JSON.stringify(outside));

ok('a sketch with a line that would close its own fence is refused', refusedSketch(['a', fence, 'b']));

// The merge danger keeps to its form or is left in the notes.
const refusedDanger = (danger) => {
  const b = compose(handOver(SKETCH, 'diff', danger)).body;
  return b.includes('The author\'s merge danger did not keep to its form of a door and a blast radius, so it is left in the author\'s notes.') && b.includes(fence + 'diff') && sectionOf(b, 'Notes from the author').includes('Merge danger');
};
ok('a door other than one-way or two-way is refused', refusedDanger(['Door: revolving', 'Blast radius: all']));
ok('a blast radius of more than one word is refused', refusedDanger(['Door: one-way', 'Blast radius: the whole node']));
ok('a missing door or blast radius is refused', refusedDanger(['Blast radius: all']) && refusedDanger(['Door: one-way']));
ok('more than one line on why is refused', refusedDanger(['Door: one-way', 'One.', 'Two.', 'Blast radius: all']) && refusedDanger(['Door: one-way', 'Blast radius: all', 'One.', 'Two.']));
ok('the two in the other order are refused', refusedDanger(['Blast radius: all', 'Door: one-way']));
ok('a line on why of more than 300 characters is refused', refusedDanger(['Door: one-way', 'x'.repeat(301), 'Blast radius: all']));
ok('the form is read without regard to case, and written in lower case', compose(handOver(SKETCH, 'diff', ['DOOR: One-Way', 'Blast Radius: Forecast'])).body.includes('**Door:** one-way\n\n**Blast Radius:** forecast'));
const loud = compose(handOver(SKETCH, 'diff', ['Door: one-way', 'Closes ROA-12, see @roar and https://e.example/x <b>', 'Blast radius: all'])).body;
ok('a line on why is made plain: no mention, link, tag or key of another issue', sectionOf(loud, 'Merge Danger').includes('Closes ROA- 12, see @ roar and https: //e.example/x  b'), sectionOf(loud, 'Merge Danger'));

// The writer's prompt names the skill and asks for the two parts in the form read here.
const WRITER = readFileSync(new URL('../../prompts/writer.system.md', import.meta.url), 'utf8');
ok('the writer\'s prompt names the pr skill among the skills meant for its task', /the ones meant for it are [^\n]*`pr`/.test(WRITER));
ok('and asks the hand-over summary to end with the sketch and the merge danger in the skill\'s form', WRITER.includes('### Sketch') && WRITER.includes('### Merge danger') && WRITER.includes('Door:') && WRITER.includes('Blast radius:'));

end();
