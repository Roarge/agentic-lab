// Work a writer found outside its issue becomes an issue of its own in Linear (GitHub issue 26, D-147). The writer puts each
// point under a fixed heading of its summary. Build the record keeps at most a few cleaned notes in the Run log's column
// found_notes, for a live write that opened a pull request and for nothing else, and nothing in the loop reads them again.
// The workflow "Report found work" files each note once, in the backlog with the found label alone, after a second scan.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, codeNodeMap, conditionOf, graphOf, missingEdges, paramsOf, run, targets } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const W = 'report-found-work.js';
const code = codeNodes(F);
const { ok, end } = counter();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);
const takes = (f) => { try { f(); return ''; } catch (e) { return e.message; } };

const generated = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const FINDINGS = generated.findings || { found_label: 'Found in other work', found_per_row: 3, found_note_chars: 600, loop_causes: ['run_lost'], events: ['loop_fault'], harmless_drop: 1, from_notice: 0 };
const config = { ...generated, findings: FINDINGS };
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-10T08:00:00.000Z', replay: null };
const sha = (c) => c.repeat(40);
const tick = String.fromCharCode(96);
const fence = tick.repeat(3);
const WORDS = /evaluation|calibration|canary|replay|demo|agentic|github\.com\/Roarge\/agentic-lab/i;

ok('the found label is Found in other work, and three notes of at most 600 characters are kept', FINDINGS.found_label === 'Found in other work' && FINDINGS.found_per_row === 3 && FINDINGS.found_note_chars === 600, shown(generated.findings));

// ---------------------------------------------------------------- the writer is asked for the section

const PROMPT = generated.prompts.writer_system;
ok('the writer is given the fixed heading, before the sketch', PROMPT.includes('`### Found outside the issue`') && PROMPT.indexOf('### Found outside the issue') < PROMPT.indexOf('### Sketch'));
ok('and told what may become of each point, in words that hold in every run', PROMPT.includes('Each point under this heading may become an issue of its own in the tracker, for a person to look at.')
  && !/will become|is filed|are filed/i.test(PROMPT.slice(PROMPT.indexOf('Found outside the issue') - 400, PROMPT.indexOf('Found outside the issue') + 600)));
ok('the writer prompt names nothing of what is measured', !WORDS.test(PROMPT));

// ---------------------------------------------------------------- Build the record keeps the notes

const SECTION = [
  'The change adds the sunrise operation.',
  '',
  '### Found outside the issue',
  '',
  '- `nodes/MetNo/Alerts.ts`: the County description has a typo.',
  '- `README.md`: the port in the example is 5679, which the',
  '  container does not listen on.',
  '* `test/support/clock.ts`: a timer is left running after the suite.',
  '- `docs/specification.md`: section 4 names a field the API dropped.',
  '',
  '### Sketch',
  '',
  fence + 'text',
  'add sunrise()',
  fence,
  '',
  '### Merge danger',
  '',
  'Door: two-way',
  'Blast radius: forecast',
].join('\n');
const writePick = { issue: { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'u', updated_at: '' }, stage: 'write', branch: 'issue/ROA-11-read-the-forecast',
  tests_tag: 'tests/ROA-11/v1', tests_sha: sha('e'), replay: false, model_id: config.without_router.writer_model, provider: 'anthropic', pseudonym: 'A Name', effort: 'medium',
  criteria: ['1'], attempt: 1, attempts_max: 5, may_return: true, left_branches: [], run_body: { caps: config.run.caps } };
const assessRun = (summary) => ({ ok: true, cause: '', detail: '', head_sha: sha('b'), metrics: {}, findings: '{}', harness: '{}', summary, no_answer: false, answered: true });
const review = { ok: true, cause: '', detail: '', note: 'The review passed.', returned: false,
  review: { made: true, kind: 'agent', run_id: 'rv1', outcome: 'pass', model: config.reviewer.model, effort: 'high', findings: [], next_attempt: '', blocking: 0, comments: 0, no_answer: false, answered: true } };
const opened = (summary, ci = 'success') => ({
  'Assess the gate': { ok: true, gate: { outcome: 'allow', asked: true, asked_status: 200, model: config.gate.classifier.model } },
  'Note the run': { started: true, run_id: 'r1' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: sha('e'), merge: null },
  'Assess run': assessRun(summary), 'Assess checks': { ok: true, cause: '', verify_output: '', verify_exit: 0, verify_ms: 1 }, 'Check push': { ok: true },
  'Read CI': { conclusion: ci }, 'Assess the review': review, 'Open pull request': { statusCode: 201, body: { number: 57 } },
});
const record = (steps, pick = writePick, b = base) => run(code('Build the record'), { 'Parse configuration': b, 'Pick one issue': pick, 'Assess the budget': { ok: true, held: [] }, ...steps }, {}, { executionId: 4400 })[0].json;
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const notesOf = (r) => (r.row.found_notes === '' ? [] : JSON.parse(r.row.found_notes));

let r = record(opened(SECTION));
let notes = notesOf(r);
ok('a live write that opened a pull request keeps the notes', r.outcome === 'pull_request' && Array.isArray(notes) && notes.length === 3, shown([r.outcome, r.cause, r.row.found_notes]));
ok('each note is one point, without its bullet, its lines joined as written', notes[0] === '`nodes/MetNo/Alerts.ts`: the County description has a typo.'
  && notes[1] === '`README.md`: the port in the example is 5679, which the\n  container does not listen on.' && notes[2] === '`test/support/clock.ts`: a timer is left running after the suite.', shown(notes));
ok('at most found_per_row notes are kept, the first ones', !notes.some((n) => n.includes('specification')));
ok('a draft keeps them too', notesOf(record(opened(SECTION, 'failure'))).length === 3);

// A takeover reads the summary the execution that handed the review over kept.
const takeover = { ...writePick, ask_gate: false, takeover: { row_id: 7, workspace_id: 'w1', handover: { 'Assess run': assessRun(SECTION), 'Note the run': { started: true, run_id: 'r1' },
  'Prepare run': { ok: true, workspace_id: 'w1', base_sha: sha('e'), merge: null }, 'Assess checks': { ok: true, cause: '', verify_output: '' }, 'Check push': { ok: true }, 'Read CI': { conclusion: 'success' } } } };
r = record({ 'Assess the review': review, 'Open pull request': { statusCode: 201, body: { number: 58 } } }, takeover);
ok('a takeover that opened the pull request keeps the notes of the summary handed over', r.outcome === 'pull_request' && notesOf(r).length === 3, shown([r.outcome, r.cause, r.row.found_notes]));

// Nothing else keeps them.
const none = (label, rec) => ok(label, rec.row.found_notes === '', shown(rec.row.found_notes));
none('a replay keeps none', record(without(opened(SECTION), 'Open pull request'), { ...writePick, replay: true }));
none('a replay keeps none, whatever it ran', record(opened(SECTION), { ...writePick, replay: true }));
none('a failed check keeps none', record({ ...without(opened(SECTION), 'Open pull request', 'Check push', 'Read CI', 'Assess the review'), 'Assess checks': { ok: false, cause: 'check_failed', detail: 'exit 1', verify_output: 'FAIL', verify_exit: 1, verify_ms: 1 } }));
none('an update keeps none', record(without(opened(SECTION), 'Open pull request'), { ...writePick, stage: 'update', pull_request: { number: 9, url: 'https://github.com/x/y/pull/9', draft: false, head_sha: sha('a') } }));
none('a planning keeps none', record({ 'Note the run': { started: true, run_id: 'r1' }, 'Assess run': assessRun(SECTION) }, { ...writePick, stage: 'plan', tests_tag: '' }));
const handing = { ...without(opened(SECTION), 'Open pull request', 'Assess the review'), 'Hand over the review': { handover: { 'Assess run': assessRun(SECTION) } } };
r = record(handing);
none('the row that hands a review over keeps none', r);
ok('and it is that row', r.outcome === 'review_due', r.outcome);
none('a summary without the section keeps none', record(opened('The change adds the sunrise operation.\n\n### Sketch\n\n' + fence + 'text\nx\n' + fence)));
none('a section with only a word for nothing keeps none', record(opened('### Found outside the issue\n\n- None.\n\n### Sketch\n')));
none('a configuration without the findings section keeps none', record(opened(SECTION), writePick, { ...base, config: { ...config, findings: undefined } }));
ok('the probe of a writer has no such column', !/found_notes/.test([...codeNodeMap('probe-a-writer.js').values()].join('\n')));

// Cut at a line, and cleaned.
const long = ['### Found outside the issue', '', '- ' + 'a'.repeat(300), '  ' + 'b'.repeat(250), '  ' + 'c'.repeat(200), '- short'].join('\n');
notes = notesOf(record(opened(long)));
ok('a note longer than found_note_chars is cut at the end of a line, with a mark that says so', notes[0] === 'a'.repeat(300) + '\n  ' + 'b'.repeat(250) + '\n(cut at 600 characters)' && notes[1] === 'short', shown(notes.map((n) => n.length)));
notes = notesOf(record(opened('### Found outside the issue\n\n- ' + 'x'.repeat(900))));
ok('a single line longer than that is cut at the bound, with the mark', notes.length === 1 && notes[0] === 'x'.repeat(600) + '\n(cut at 600 characters)', shown(notes.map((n) => n.length)));
notes = notesOf(record(opened('### Found outside the issue\n\n- ' + 'y'.repeat(600))));
ok('a note of exactly the bound is not cut and has no mark', same(notes, ['y'.repeat(600)]));
const hidden = String.fromCharCode(0x202e) + 'evil' + String.fromCharCode(0x200b) + 'word' + String.fromCharCode(0x2066) + String.fromCharCode(0x7);
notes = notesOf(record(opened('### Found outside the issue\n\n- a ' + hidden + ' b')));
ok('characters that hide or turn text are taken out, and so are control characters', notes[0] === 'a evilword b', shown(notes));
notes = notesOf(record(opened('### Found outside the issue\n\n' + fence + 'text\n- not a point\n' + fence + '\n- a point\n### Sketch\n- not found')));
ok('a bullet inside a fenced block is not a point, and the section ends at the next heading', same(notes, ['a point']), shown(notes));
notes = notesOf(record(opened('### FOUND OUTSIDE THE ISSUE\n- one\n\n### Found outside the issue\n- two')));
ok('the heading is read in any case, and the last one counts as the sketch does', same(notes, ['two']), shown(notes));
// A fence closes only on a fence of the same character at least as long (CommonMark). The four-backtick wrapper the
// prompt shows, with a three-backtick block inside it, stays one block, so a heading copied inside it is not the section.
const wrapped = ['### Found outside the issue', '- real', '', tick.repeat(4) + 'markdown', '### Found outside the issue', '', fence + 'text', '- inside', fence, '', '- also inside', tick.repeat(4)].join('\n');
notes = notesOf(record(opened(wrapped)));
ok('a four-backtick wrapper with a three-backtick block inside it is one block, and nothing in it counts', same(notes, ['real']), shown(notes));
notes = notesOf(record(opened(['### Found outside the issue', '~~~', '- in tildes', fence, '- still in tildes', '~~~', '- after'].join('\n'))));
ok('a tilde fence is not closed by backticks', same(notes, ['after']), shown(notes));
notes = notesOf(record(opened(['### Found outside the issue', tick.repeat(4), '- in', tick.repeat(5), '- after'].join('\n'))));
ok('a longer fence of the same character closes it', same(notes, ['after']), shown(notes));
// A heading is one as CommonMark reads it: at most three spaces before it and no tab (review of D-147).
notes = notesOf(record(opened(['### Found outside the issue', '- real', '', '    ### Found outside the issue', '    - in indented code'].join('\n'))));
ok('an indented heading, which is code, does not replace the real section', same(notes, ['real']), shown(notes));
notes = notesOf(record(opened(['### Found outside the issue', '- real', '', '\t### Found outside the issue', '- after a tab'].join('\n'))));
ok('nor does a heading after a tab', same(notes, ['real', 'after a tab']), shown(notes));
notes = notesOf(record(opened(['   ### Found outside the issue ###', '- three spaces and a closing sequence'].join('\n'))));
ok('a heading with three spaces before it and a closing sequence counts', same(notes, ['three spaces and a closing sequence']), shown(notes));
notes = notesOf(record(opened(['### Found outside the issue', '- one', '    ## not a heading', '- two', '## Next', '- not found'].join('\n'))));
ok('an indented line of hashes does not end the section, a heading does', same(notes, ['one\n    ## not a heading', 'two']), shown(notes));
const inItem = ['### Found outside the issue', '- a point with code:', '      ' + fence + 'text', '      ### Found outside the issue', '      - not a point', '      ' + fence, '- second'].join('\n');
notes = notesOf(record(opened(inItem)));
ok('a fence inside a list item indented six spaces stays in its point, and nothing in it is a heading or a point', notes.length === 2 && notes[0].startsWith('a point with code:\n      ' + fence) && notes[0].includes('      - not a point') && notes[1] === 'second', shown(notes));

// ---------------------------------------------------------------- nothing in the loop reads them again

const readers = [...codeNodeMap(F)].filter(([, c]) => /found_notes|Found outside the issue|FOUND_HEADING/i.test(c)).map(([n]) => n).sort();
ok('only Build the record names the notes in the loop', same(readers, ['Build the record']), shown(readers));
ok('Compose the review reads no summary of the writer and no found note', !/summary|found_notes|Found outside/i.test(code('Compose the review')));
const handover = run(code('Hand over the review'), {
  'Pick one issue': { ...writePick, run_body: { caps: {} }, prompts: {}, earlier_notes: [], notes_scan: {}, mark_in_progress: {}, earlier_failure: '' },
  'Choose the issue': { issue: { key: 'ROA-11', title: 't', text: 'x', labels: [] } }, 'Build the record': { row: { found_notes: '["secret note"]' } },
  'Assess run': assessRun('x'),
}, {})[0].json.handover;
ok('the handover holds no found_notes', !/found_notes|secret note/.test(JSON.stringify(handover)), Object.keys(handover).join());
const pickCode = code('Pick one issue');
ok('the next writer\'s task is built from no found note', !/found_notes|Found outside/i.test(pickCode) && !/found_notes|Found outside/i.test(code('Prepare run')));

// ---------------------------------------------------------------- Report found work

const fw = codeNodes(W);
const fwConfig = { ...config, target: { ...config.target, repository: 'Owner/node' }, linear: { ...config.linear, team_id: 'team-1', team_key: 'ROA' } };
const parsed = run(fw('Parse configuration'), {}, [{ value: JSON.stringify(fwConfig) }])[0].json;
ok('the configuration is taken whole', parsed.config.findings.found_label === 'Found in other work');
ok('a configuration without the findings section stops the workflow', takes(() => run(fw('Parse configuration'), {}, [{ value: JSON.stringify({ ...fwConfig, findings: undefined }) }])) !== '');
ok('a found label that is the ready label or the release label stops it', takes(() => run(fw('Parse configuration'), {}, [{ value: JSON.stringify({ ...fwConfig, findings: { ...FINDINGS, found_label: fwConfig.gate.release_label } }) }])) !== '');

// Where it runs.
ok('the stop switch is read first, and a stopped loop files nothing', same(targets(W, 'Loop stopped?', 0), []) && same(targets(W, 'Loop stopped?', 1), ['Read the recent rows']), shown([targets(W, 'Loop stopped?', 0), targets(W, 'Loop stopped?', 1)]));
ok('the path from the rows to the links is wired', missingEdges(W, [
  ['Every five minutes', 0, 'Read configuration'], ['Read configuration', 0, 'Parse configuration'], ['Parse configuration', 0, 'Read the stop switch'], ['Read the stop switch', 0, 'Loop stopped?'],
  ['Read the recent rows', 0, 'Read the withheld notices'], ['Read the withheld notices', 0, 'Pick the notes'], ['Pick the notes', 0, 'Any notes?'], ['Any notes?', 0, 'Find the found issues'],
  ['Find the found issues', 0, 'Plan the filing'], ['Plan the filing', 0, 'Anything to file?'], ['Anything to file?', 0, 'Scan the notes'], ['Scan the notes', 0, 'Weigh the scan'],
  ['Weigh the scan', 0, 'Any withheld?'], ['Any withheld?', 0, 'Note the withheld'], ['Note the withheld', 0, 'Write the withheld notice'], ['Write the withheld notice', 0, 'Go on with the filing'],
  ['Any withheld?', 1, 'Go on with the filing'], ['Go on with the filing', 0, 'Any to create?'], ['Any to create?', 0, 'Create the issues'], ['Create the issues', 0, 'Plan the links'],
  ['Any to create?', 1, 'Plan the links'], ['Plan the links', 0, 'Any to link?'], ['Any to link?', 0, 'Link the issues'],
  ['Link the issues', 0, 'Check the links'], ['Any to link?', 1, 'Check the links'], ['Check the links', 0, 'Any lost?'], ['Any lost?', 0, 'Note the lost'],
  ['Note the lost', 0, 'Write the lost notice'], ['Write the lost notice', 0, 'End the look'], ['Any lost?', 1, 'End the look'],
]) === '', missingEdges(W, []));
// A failure fails the execution, so that When the loop fails says so (review of D-147). Only the stop switch, whose
// silence stops nothing, and the scan, whose silence withholds every note, go on after an error.
const goesOn = graphOf(W).nodes.filter((n) => n.onError !== undefined).map((n) => n.name).sort();
ok('no node of Report found work goes on after an error but the stop switch and the scan', same(goesOn, ['Read the stop switch', 'Scan the notes']), shown(goesOn));
const rowsRead = graphOf(W).node('Read the recent rows');
ok('the rows are read once from the Run log, the loop\'s only, from the last seven days', rowsRead.executeOnce === true && rowsRead.alwaysOutputData === true && rowsRead.onError === undefined
  && rowsRead.parameters.dataTableId.cachedResultName === 'Run log' && same(rowsRead.parameters.filters.conditions.map((c) => [c.keyName, c.condition]), [['source', 'eq'], ['started_at', 'gte']])
  && rowsRead.parameters.filters.conditions[0].keyValue === 'loop' && /7 \* 24 \* 3600 \* 1000/.test(rowsRead.parameters.filters.conditions[1].keyValue), shown(rowsRead.parameters));
const scanNode = graphOf(W).node('Scan the notes');
ok('the notes are scanned by the runner\'s identity scan, executed once', scanNode.executeOnce === true && /\/identity-scan$/.test(scanNode.parameters.url) && scanNode.parameters.method === 'POST' && scanNode.onError === 'continueRegularOutput');
for (const name of ['Find the found issues', 'Create the issues', 'Link the issues']) {
  const n = graphOf(W).node(name);
  ok(name + ' asks Linear with the stored credential', n.parameters.url === 'https://api.linear.app/graphql' && n.credentials && n.credentials.linearApi && n.credentials.linearApi.name === 'Linear account');
}
const noticeWrite = graphOf(W).node('Write the withheld notice');
ok('a withheld note is written to Notices, and a write that fails fails the execution', noticeWrite.parameters.dataTableId.cachedResultName === 'Notices' && noticeWrite.parameters.operation === 'insert'
  && noticeWrite.onError === undefined && noticeWrite.alwaysOutputData === true);
// Its failure workflow, When the loop fails, is set in n8n after an import, since that setting is not in the exports.
ok('Report found work runs in the order v1', graphOf(W).settings && graphOf(W).settings.executionOrder === 'v1');
ok('every node of Report found work has a place in a lane', graphOf(W).nodes.filter((n) => !n.type.endsWith('stickyNote')).every((n) => Array.isArray(n.position)) && graphOf(W).nodes.filter((n) => n.type.endsWith('stickyNote')).length === 2);

// Which notes.
const PR = 'https://github.com/Owner/node/pull/';
const loopRow = (id, key, number, found, extra = {}) => ({ id, source: 'loop', stage: 'write', issue_key: key, pr_number: number, pr_url: PR + number, head_sha: sha('d'), found_notes: JSON.stringify(found), started_at: new Date().toISOString(), ...extra });
const pickNotes = (rows, withheld = []) => run(fw('Pick the notes'), { 'Parse configuration': parsed, 'Read the recent rows': rows }, withheld)[0].json;
let p = pickNotes([loopRow(10, 'ROA-11', 5, ['one', 'two']), loopRow(11, 'ROA-12', 6, [])]);
ok('each note of a row is one, numbered k of n', p.none === false && same(p.notes.map((n) => [n.key, n.number, n.k, n.n, n.text]), [['ROA-11', 5, 1, 2, 'one'], ['ROA-11', 5, 2, 2, 'two']]), shown(p.notes));
ok('each note carries its marker line', p.notes[0].marker === 'Noted with pull request #5 of Owner/node, point 1.' && p.notes[0].url === PR + '5' && p.notes[0].head === sha('d'));
ok('the query asks for the found issues by the words of the marker, the found label by name and the source issues by number', p.query.variables.mark === 'Noted with pull request'
  && p.query.variables.label === 'Found in other work' && same(p.query.variables.numbers, [11]) && p.query.variables.team === 'team-1'
  && p.query.query.includes('description: { contains: $mark }') && p.query.query.includes('issueLabels(first: 50, filter: { name: { eq: $label } })'), p.query.query);
ok('a row of a replay is not read', pickNotes([loopRow(10, 'ROA-11', 5, ['one'], { source: 'replay' })]).none === true);
ok('a row whose pull request is in another repository is not read', pickNotes([loopRow(10, 'ROA-11', 5, ['one'], { pr_url: 'https://github.com/Other/node/pull/5' })]).none === true);
ok('a row whose address does not match its number is not read', pickNotes([loopRow(10, 'ROA-11', 5, ['one'], { pr_url: PR + '6' })]).none === true);
ok('a row with notes that are not a list of texts is not read', pickNotes([loopRow(10, 'ROA-11', 5, ['one'], { found_notes: '{"a":1}' })]).none === true && pickNotes([loopRow(10, 'ROA-11', 5, [], { found_notes: 'not json' })]).none === true);
ok('a Run log that could not be read fails the execution', /the Run log could not be read/.test(takes(() => pickNotes([{ error: 'no table' }]))));
ok('so do notices that could not be read', /the notices could not be read/.test(takes(() => pickNotes([loopRow(10, 'ROA-11', 5, ['one'])], [{ error: 'no table' }]))));
const flaggedNotice = { id: 3, event: 'found_note_withheld', text: 'A note found while working on ROA-11 was not filed in Linear: the scan found something in it. Noted with pull request #5 of Owner/node, point 1.' };
p = pickNotes([loopRow(10, 'ROA-11', 5, ['one', 'two'])], [flaggedNotice]);
ok('a note the scan found something in is never tried again', same(p.notes.map((n) => n.k), [2]), shown(p.notes));
p = pickNotes([loopRow(10, 'ROA-11', 5, ['one', 'two'])], [{ ...flaggedNotice, text: flaggedNotice.text.replace('the scan found something in it', 'it holds a credential shape') }]);
ok('nor is a note that held a credential shape', same(p.notes.map((n) => n.k), [2]), shown(p.notes));
const unscannedNotice = { ...flaggedNotice, text: flaggedNotice.text.replace('the scan found something in it', 'the scan gave no answer, so it is tried again at the next look') };
p = pickNotes([loopRow(10, 'ROA-11', 5, ['one'])], [unscannedNotice]);
ok('a note the scan gave no answer on is tried again, and known as told', p.notes.length === 1 && p.notes[0].told === true, shown(p.notes));

// What is filed.
const label = (id, team) => ({ id, name: 'Found in other work', team: team ? { id: team } : null });
const linear = (found = [], labels = [label('lb-ws', null), label('lb-found', 'team-1')], source = [{ id: 'uuid-ROA-11', identifier: 'ROA-11' }]) => ({ data: { found: { pageInfo: { hasNextPage: false }, nodes: found }, label: { nodes: labels }, source: { pageInfo: { hasNextPage: false }, nodes: source } } });
const picked = pickNotes([loopRow(10, 'ROA-11', 5, ['`README.md`: see https://example.com and @someone, and ROA-99.\n### not a heading', 'two'])]);
const planFiling = (answer, notesIn = picked) => run(fw('Plan the filing'), { 'Parse configuration': parsed, 'Pick the notes': notesIn }, answer)[0].json;
let pl = planFiling(linear());
ok('a note without its issue is filed', pl.none === false && pl.create.length === 2 && pl.repair.length === 0, shown(pl));
const create = pl.create[0];
ok('in the team, in the backlog, with exactly the found label, a label of the team before one of the workspace', create.query.variables.team === 'team-1' && create.query.variables.state === config.linear.states['Backlog']
  && create.query.variables.label === 'lb-found' && create.query.query.includes('labelIds: [$label]') && (create.query.query.match(/labelIds/g) || []).length === 1, shown(create.query));
ok('the create asks for nothing but the issue', /^mutation Found\(\$team: String!, \$state: String!, \$label: String!, \$title: String!, \$description: String!\) \{ created: issueCreate\(input: \{ teamId: \$team, stateId: \$state, labelIds: \[\$label\], title: \$title, description: \$description \}\) \{ success issue \{ id identifier description \} \} \}$/.test(create.query.query), create.query.query);
ok('its title names the issue it was found in and which point it is', create.query.variables.title === 'Found while working on ROA-11 (1 of 2)', create.query.variables.title);
const desc = create.query.variables.description;
ok('its description says what it is, all that was changed in the note, and ends with the marker', desc.includes('except that hidden characters are taken out, angle brackets become spaces, links, mentions and the keys of other issues are broken so that they do not link, and a long note is cut where it says so.'));
ok('its description says what it is, quotes the note made inert and ends with the marker', desc.startsWith('While working on ROA-11, the author of a change for it noted the point below')
  && desc.includes('\n> ') && desc.endsWith('\n\nNoted with pull request #5 of Owner/node, point 1.') && !desc.includes('https://example.com') && !desc.includes('@someone') && !/\bROA-99\b/.test(desc)
  && desc.includes('> \\### not a heading'), desc);
ok('the template names nothing of what is measured and tells nothing false', !WORDS.test(desc) && !WORDS.test(create.query.variables.title) && !/[;—]/.test(desc.replace(/\n> [^\n]*/g, '')), desc);
ok('the note is scanned as it is filed', pl.scan.texts.n0 === create.query.variables.title + '\n' + desc && same(pl.scan.terms, config.identity_terms) && create.scan_name === 'n0');
const existing = (marker, attachments = [PR + '5'], relations = [{ type: 'related', relatedIssue: { id: 'uuid-ROA-11' } }]) => ({ id: 'found-1', identifier: 'ROA-80', description: 'x\n\n' + marker,
  attachments: { nodes: attachments.map((url) => ({ url })) }, relations: { nodes: relations } });
pl = planFiling(linear([existing('Noted with pull request #5 of Owner/node, point 1.'), existing('Noted with pull request #5 of Owner/node, point 2.')]));
ok('a note whose issue is there and linked is left alone', pl.none === true || (pl.create.length === 0 && pl.repair.length === 0), shown(pl));
pl = planFiling(linear([existing('Noted with pull request \\#5 of Owner/node, point 1\\.'), existing('Noted with pull request #5 of Owner/node, point 2.')]));
for (const [how, marker] of [['as HTML entities', 'Noted with pull request &#35;5 of Owner&#x2F;node, point 1&period;'], ['with the number and the repository as links', 'Noted with pull request [#5](https://github.com/Owner/node/pull/5) of [Owner/node](<https://github.com/Owner/node>), point 1.'], ['with a named entity', 'Noted with pull request &num;5 of Owner/node, point 1.']]) {
  pl = planFiling(linear([existing(marker), existing('Noted with pull request #5 of Owner/node, point 2.')]));
  ok('a marker Linear wrote ' + how + ' is still found', pl.none === true || (pl.create.length === 0 && pl.repair.length === 0), shown(pl));
}
// No cap is silent: a full page, or one that does not say, fails the look rather than file a note again or skip one.
const paged = (part, info) => { const a = linear(); a.data[part].pageInfo = info; return a; };
ok('a full page of found issues fails the execution', /full page of found issues/.test(takes(() => planFiling(paged('found', { hasNextPage: true })))));
ok('so does a full page of source issues', /full page of source issues/.test(takes(() => planFiling(paged('source', { hasNextPage: true })))));
ok('and an answer that does not say whether there are more', /did not say/.test(takes(() => planFiling(paged('found', undefined)))));
ok('the query asks for 250 of each and whether there are more', /found: issues\(first: 250,/.test(picked.query.query) && /source: issues\(first: 250,/.test(picked.query.query)
  && (picked.query.query.match(/pageInfo \{ hasNextPage \}/g) || []).length === 2, picked.query.query);
ok('notes found in more than 250 issues fail the execution', /more than the 250/.test(takes(() => pickNotes(Array.from({ length: 251 }, (_, i) => loopRow(i + 1, 'ROA-' + (i + 1), i + 1, ['a']))))));
ok('notes found in 250 issues do not', pickNotes(Array.from({ length: 250 }, (_, i) => loopRow(i + 1, 'ROA-' + (i + 1), i + 1, ['a']))).notes.length === 250);
ok('a marker Linear wrote with backslashes before its punctuation is still found', pl.none === true || (pl.create.length === 0 && pl.repair.length === 0), shown(pl));
pl = planFiling(linear([existing('Noted with pull request #5 of Owner/node, point 1.', []), existing('Noted with pull request #5 of Owner/node, point 2.', [PR + '5'], [])]));
ok('a found issue without its attachment gets it again, and one without its relation gets that', pl.create.length === 0 && pl.repair.length === 2
  && pl.repair[0].query.query.includes('attachmentCreate') && !pl.repair[0].query.query.includes('issueRelationCreate')
  && pl.repair[1].query.query.includes('issueRelationCreate') && !pl.repair[1].query.query.includes('attachmentCreate'), shown(pl.repair));
ok('the relation is related, never blocks', pl.repair[1].query.query.includes('type: related') && !/blocks|duplicate/.test(pl.repair[1].query.query) && pl.repair[1].query.variables.related === 'uuid-ROA-11');
ok('without the found label in Linear the execution fails', /the label Found in other work is not in Linear/.test(takes(() => planFiling(linear([], [])))));
ok('and so it does with the label of another team alone', /is not in Linear/.test(takes(() => planFiling(linear([], [label('lb-other', 'team-2')])))));
pl = planFiling(linear([], undefined, []));
ok('a note whose source issue Linear does not give is not filed', pl.none === true || pl.create.length === 0);
ok('a query Linear refuses fails the execution', /Linear did not answer the query/.test(takes(() => planFiling({ errors: [{ message: 'x' }] }))) && /Linear did not answer/.test(takes(() => planFiling({}))));
const many = pickNotes(Array.from({ length: 6 }, (_, i) => loopRow(20 + i, 'ROA-11', 30 + i, ['a', 'b', 'c'])));
pl = planFiling(linear(), many);
ok('at most ten notes are dealt with in one look', pl.create.length === 10, String(pl.create.length));

// A note in the shape of a credential is withheld for good, as a flagged note is, and is never sent to the scan or to Linear.
const KEYS = {
  'an Anthropic key': 'sk-ant-' + 'api03-' + 'Ab1Cd2Ef3Gh4Ij5Kl6Mn',
  'a GitHub token': 'ghs' + '_' + 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6J7k8',
  'a short GitHub token': 'ghp' + '_' + 'Ab12Cd34Ef',
  'a Linear key': 'lin' + '_api_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4',
  'a short Fireworks key': 'fw' + '_' + 'a1B2c3D4e5F6',
  'a password in an address': 'https://' + 'user:pa55word' + '@example.com/x',
  'a long run of letters and digits with no prefix': 'Q1w2E3r4T5y6U7i8'.repeat(2) + 'Zz',
};
for (const [what, secret] of Object.entries(KEYS)) {
  const withSecret = pickNotes([loopRow(10, 'ROA-11', 5, ['clean point', 'the client sends ' + secret + ' in a test'])]);
  const plan = planFiling(linear(), withSecret);
  const held = plan.create.find((c) => c.k === 2);
  ok('a note with ' + what + ' is marked and kept out of the scan and the create', held && held.secret === true && held.query === undefined && !JSON.stringify(plan.scan).includes(secret)
    && Object.keys(plan.scan.texts).length === 1 && plan.create.find((c) => c.k === 1).scan_name === 'n0', shown(plan.create.map((c) => [c.k, c.secret, c.scan_name])));
  const weighed = run(fw('Weigh the scan'), { 'Plan the filing': plan, 'Parse configuration': parsed }, { statusCode: 200, body: { findings: [], mixed_script: [] } })[0].json;
  ok('and is withheld with a notice that names the reason and never the match, whatever the scan says', weighed.create.length === 1 && weighed.create[0].k === 1 && weighed.notices.length === 1
    && weighed.notices[0].text === 'A note found while working on ROA-11 was not filed in Linear: it holds a credential shape. Noted with pull request #5 of Owner/node, point 2.'
    && !JSON.stringify(weighed).includes(secret), shown(weighed.notices));
}
for (const [what, text] of [['a commit hash', 'see ' + 'abcdef0123456789'.repeat(2) + 'abcdef01'], ['a path with a key of the tracker', 'test/acceptance/ROA-12/sunrise_times_in_the_arctic_2026.test.mts'], ['the name of a prefix alone', 'the variable fw_ is unused']]) {
  const plan = planFiling(linear(), pickNotes([loopRow(10, 'ROA-11', 5, ['x ' + text])]));
  ok('a note with ' + what + ' is not taken for a credential', plan.create[0].secret === false, shown(plan.create[0].secret));
}

// The second scan.
const toFile = planFiling(linear());
const weigh = (res) => run(fw('Weigh the scan'), { 'Plan the filing': toFile, 'Parse configuration': parsed }, res)[0].json;
let w = weigh({ statusCode: 200, body: { findings: [], mixed_script: [] } });
ok('notes the scan found clean are filed', w.create.length === 2 && w.notices.length === 0);
w = weigh({ statusCode: 200, body: { findings: [{ name: 'n0', line: 1, term_index: 2 }], mixed_script: [] } });
ok('a note the scan flags is withheld and written as a notice', w.create.length === 1 && w.create[0].k === 2 && w.notices.length === 1 && w.notices[0].event === 'found_note_withheld', shown(w.notices));
ok('the notice says which note, and nothing of what was found', w.notices[0].text === 'A note found while working on ROA-11 was not filed in Linear: the scan found something in it. Noted with pull request #5 of Owner/node, point 1.'
  && w.notices[0].workflow === 'Report found work' && w.notices[0].sent === false && w.notices[0].seen === false, shown(w.notices[0]));
const FIXTURE = JSON.parse(readFileSync(new URL('../../scripts/fixtures/fault-notices.json', import.meta.url), 'utf8'));
const asFixture = (n) => FIXTURE.find((f) => f.event === n.event && f.text === n.text.replace('ROA-11', 'ROA-12').replace('point 1.', 'point 2.'));
ok('the notice has the form the filing script reads', asFixture(w.notices[0]) !== undefined);
w = weigh({ statusCode: 200, body: { findings: [], mixed_script: [{ name: 'n1', line: 1 }] } });
ok('so does a note with a letter from outside the allowed alphabets', w.create.length === 1 && w.create[0].k === 1 && w.notices.length === 1);
w = weigh({ statusCode: 500, body: {} });
ok('a scan that gives no answer files nothing, and says so once', w.create.length === 0 && w.notices.length === 2 && w.notices.every((n) => n.text.includes('the scan gave no answer, so it is tried again at the next look')));
w = run(fw('Weigh the scan'), { 'Plan the filing': { ...toFile, create: toFile.create.map((c) => ({ ...c, told: true })) }, 'Parse configuration': parsed }, { statusCode: 500 })[0].json;
ok('and not again for a note already told of', w.create.length === 0 && w.notices.length === 0);
w = weigh({ statusCode: 503, body: { findings: [], mixed_script: [] } });
ok('an answer of the scan with any status but 200 withholds every note, whatever its body says', w.create.length === 0 && w.notices.length === 2, shown(w));
w = weigh({ statusCode: 200, body: { findings: [{ name: 'nx' }], mixed_script: [] } });
ok('a finding that names no note withholds every note', w.create.length === 0 && w.notices.length === 2);

// The links of a new issue.
const goOn = run(fw('Go on with the filing'), { 'Weigh the scan': weigh({ statusCode: 200, body: { findings: [], mixed_script: [] } }) }, {}).map((i) => i.json);
ok('the filing goes on with one item for each issue to create', goOn.length === 2 && goOn[0].query.variables.title.endsWith('(1 of 2)'));
const links = (answers) => run(fw('Plan the links'), { 'Go on with the filing': goOn, 'Create the issues': answers, 'Weigh the scan': { create: [], repair: [], notices: [] } }, answers).map((i) => i.json);
const made = (id, marker = 'Noted with pull request #5 of Owner/node, point 1.') => ({ data: { created: { success: true, issue: { id, identifier: 'ROA-90', description: 'x\n\n' + marker } } } });
const second = 'Noted with pull request #5 of Owner/node, point 2.';
let l = links([made('found-9'), { errors: [{ message: 'no' }] }]);
ok('a created issue gets the pull request attached with its head, and a related link to the issue it was found in', l.length === 1 && l[0].query.variables.id === 'found-9'
  && l[0].query.variables.url === PR + '5' && l[0].query.variables.subtitle.includes(sha('d').slice(0, 12)) && l[0].query.variables.related === 'uuid-ROA-11'
  && l[0].query.query.includes('attachmentCreate(input: { issueId: $id, url: $url, title: $title, subtitle: $subtitle })')
  && l[0].query.query.includes('issueRelationCreate(input: { issueId: $id, relatedIssueId: $related, type: related })'), shown(l));
ok('and a create Linear refused is listed as failed', same(l[0].failed, ['ROA-11 point 2: not created']), shown(l[0].failed));
l = links([{ errors: [{ message: 'no' }] }, { data: { created: { success: true, issue: { identifier: 'ROA-91' } } } }]);
ok('an issue that was not created, or came back with no id, is linked to nothing and listed as failed', l.length === 1 && l[0].none === true && l[0].failed.length === 2, shown(l));
l = links([made('found-9'), made('found-10', 'something else')]);
ok('an issue whose description came back without its marker line is listed as failed, and still linked', l.length === 2 && same(l[0].failed, ['ROA-90: no marker line']), shown(l));
ok('and a notice is made that it is never filed again', l[0].lost.length === 1 && l[0].lost[0].event === 'found_note_withheld'
  && l[0].lost[0].text === 'A note found while working on ROA-11 was filed in Linear as ROA-90, but its marker line did not come back, so it is not filed again. ' + second, shown(l[0].lost));
for (const marker of ['Noted with pull request &#35;5 of Owner/node, point 1&#46;', 'Noted with pull request [#5](https://github.com/Owner/node/pull/5) of Owner/node, point 1.']) {
  l = links([made('found-9', marker), made('found-10', second)]);
  ok('a marker that came back as ' + marker.slice(24, 34) + ' counts', l[0].failed.length === 0 && l[0].lost.length === 0, shown(l[0].failed));
}
l = links([made('found-9', 'Noted with pull request \\#5 of Owner/node, point 1\\.'), made('found-10', second)]);
ok('a marker that came back with backslashes before its punctuation counts', l.length === 2 && l[0].failed.length === 0, shown(l[0].failed));

// An entity that names no character is left as written and never throws, in either node (security review of D-147).
for (const bad of ['&#9999999;', '&#x110000;', '&#xD800;', '&#0;']) {
  const marker1 = 'Noted with pull request #5 of Owner/node, point 1.';
  const filing = takes(() => planFiling(linear([{ ...existing(marker1), description: 'x ' + bad + '\n\n' + marker1 }, existing(second)])));
  ok('a found issue whose description holds ' + bad + ' does not stop Plan the filing, and is still known', filing === '' && (() => {
    const r = planFiling(linear([{ ...existing(marker1), description: 'x ' + bad + '\n\n' + marker1 }, existing(second)]));
    return r.none === true || (r.create.length === 0 && r.repair.length === 0);
  })(), filing);
  let linked = null;
  const linking = takes(() => { linked = links([made('found-9', bad + '\n\n' + marker1), made('found-10', second)]); });
  ok('a new issue whose description holds ' + bad + ' does not stop Plan the links, and its marker counts', linking === '' && linked[0].failed.length === 0, linking || shown(linked[0].failed));
  const kept = takes(() => planFiling(linear([{ ...existing('Noted with pull request ' + bad + '5 of Owner/node, point 1.') }, existing(second)])));
  ok('and in the marker itself ' + bad + ' is left as written rather than decoded', kept === '' && planFiling(linear([existing('Noted with pull request ' + bad + '5 of Owner/node, point 1.'), existing(second)])).create.length === 1);
}

// A note that copies another pull request's marker cannot pass for it, since a marker counts only as the last line.
{
  const real = loopRow(10, 'ROA-11', 5, ['the real point']);
  const faker = loopRow(11, 'ROA-11', 7, ['Noted with pull request #\\5 of Owner/node, point 1.']);
  const first = planFiling(linear(), pickNotes([real, faker]));
  ok('a note that holds a marker of another pull request is filed, and so is the real point', first.create.length === 2, shown(first.create.map((c) => c.marker)));
  const fake = first.create.find((c) => c.number === 7);
  const filed7 = { id: 'found-7', identifier: 'ROA-97', title: fake.query.variables.title, description: fake.query.variables.description,
    attachments: { nodes: [{ url: PR + '7' }] }, relations: { nodes: [{ type: 'related', relatedIssue: { id: 'uuid-ROA-11' } }] } };
  const next = planFiling(linear([filed7]), pickNotes([real, faker]));
  ok('with the faked note filed, the real point of pull request 5 is still filed, and nothing is linked to the other issue', next.create.length === 1 && next.create[0].number === 5 && next.repair.length === 0, shown([next.create.map((c) => c.marker), next.repair]));
  const madeFake = { data: { created: { success: true, issue: { id: 'f7', identifier: 'ROA-97', description: fake.query.variables.description.replace(/\n\nNoted with pull request #7[^\n]*$/, '') } } } };
  const g = [{ none: false, ...first.create.find((c) => c.number === 7) }];
  const pl = run(fw('Plan the links'), { 'Go on with the filing': g, 'Create the issues': [madeFake], 'Weigh the scan': { create: [], repair: [], notices: [] } }, [madeFake]).map((i) => i.json);
  ok('a new issue whose only marker is inside its quoted note has lost its marker', pl[0].failed.length === 1 && pl[0].lost.length === 1, shown(pl[0].failed));
}
ok('the found issues are asked for by the words of the marker or by the found label, with their titles', picked.query.query.includes('or: [{ description: { contains: $mark } }, { labels: { name: { eq: $label } } }]')
  && /nodes \{ id identifier title description/.test(picked.query.query), picked.query.query);

// The end of a look fails the execution for a create or a link that Linear did not take.
const checked = (planned, answers) => run(fw('Check the links'), { 'Plan the links': planned, ...(answers ? { 'Link the issues': answers } : {}) }, answers || planned)[0].json;
const endLook = (c) => takes(() => run(fw('End the look'), { 'Check the links': c }, c));
const checkLinks = (planned, answers) => endLook(checked(planned, answers));
ok('a look in which everything was taken ends as usual', checkLinks(links([made('found-9'), made('found-10', second)]), [{ data: { attach: { success: true }, relate: { success: true } } }, { data: { attach: { success: true }, relate: { success: true } } }]) === '');
ok('a link Linear refused fails it', /a link was not made/.test(checkLinks(links([made('found-9'), made('found-10', second)]), [{ data: { attach: { success: true }, relate: { success: true } } }, { errors: [{ message: 'no' }] }])));
ok('so does a link that is not confirmed in full', /a link was not made/.test(checkLinks(links([made('found-9'), made('found-10', second)]), [{ data: { attach: { success: true }, relate: { success: false } } }, { data: { attach: { success: true }, relate: { success: true } } }])));
ok('and a create that failed, after the links that could be made', /ROA-11 point 2: not created/.test(checkLinks(links([made('found-9'), { errors: [{ message: 'no' }] }]), [{ data: { attach: { success: true }, relate: { success: true } } }])));
ok('and one with nothing to link', /not created/.test(checkLinks(links([{ errors: [{ message: 'no' }] }, { errors: [{ message: 'no' }] }]))));
ok('a look with nothing to link and nothing failed ends as usual', checkLinks([{ none: true, failed: [] }]) === '');
ok('the notices of a lost marker are handed on to be written before the look fails', (() => {
  const c = checked(links([made('found-9', 'mangled'), made('found-10', second)]), [{ data: { attach: { success: true }, relate: { success: true } } }, { data: { attach: { success: true }, relate: { success: true } } }]);
  return c.lost.length === 1 && /no marker line/.test(endLook(c)) && run(fw('Note the lost'), { 'Check the links': c }, c).length === 1;
})());
const lostWrite = graphOf(W).node('Write the lost notice');
ok('the notice of a lost marker is written to Notices, and a write that fails fails the execution', lostWrite.parameters.dataTableId.cachedResultName === 'Notices' && lostWrite.parameters.operation === 'insert' && lostWrite.onError === undefined);
ok('Any lost? reads the item it is given', conditionOf(W, 'Any lost?') === '$json.lost.length > 0');

// Three looks at a note whose issue comes back without its marker: one issue and one notice, never one issue a look.
{
  const store = [];
  let creates = 0;
  const failures = [];
  const filedIssue = { id: 'f0', identifier: 'ROA-90', description: 'mangled', attachments: { nodes: [{ url: PR + '5' }] }, relations: { nodes: [{ type: 'related', relatedIssue: { id: 'uuid-ROA-11' } }] } };
  for (let look = 0; look < 3; look++) {
    const pk = pickNotes([loopRow(10, 'ROA-11', 5, ['one'])], store);
    if (pk.none) continue;
    const pf = planFiling(linear(creates > 0 ? [filedIssue] : []), pk);
    if (pf.none) continue;
    const wg = run(fw('Weigh the scan'), { 'Plan the filing': pf, 'Parse configuration': parsed }, { statusCode: 200, body: { findings: [], mixed_script: [] } })[0].json;
    const g = run(fw('Go on with the filing'), { 'Weigh the scan': wg }, {}).map((i) => i.json);
    const answers = g.filter((x) => x.none !== true).map(() => ({ data: { created: { success: true, issue: { id: 'f0', identifier: 'ROA-90', description: 'mangled' } } } }));
    creates += answers.length;
    const pl = run(fw('Plan the links'), { 'Go on with the filing': g, 'Create the issues': answers, 'Weigh the scan': wg }, answers).map((i) => i.json);
    const c = checked(pl, pl.filter((x) => x.none !== true).map(() => ({ data: { attach: { success: true }, relate: { success: true } } })));
    c.lost.forEach((n, i) => store.push({ id: 500 + store.length + i, ...n }));
    failures.push(endLook(c));
  }
  ok('three looks at a note whose marker does not come back file one issue and write one notice', creates === 1 && store.length === 1 && failures.length === 1 && /no marker line/.test(failures[0]), shown({ creates, store, failures }));
}

// A note whose marker did not come back is known by its title and its pull request, even when the notice could not be written.
{
  let creates = 0;
  const failures = [];
  let filedIssue = null;
  for (let look = 0; look < 3; look++) {
    const pk = pickNotes([loopRow(10, 'ROA-11', 5, ['one'])], []);
    const pf = planFiling(linear(filedIssue ? [filedIssue] : []), pk);
    if (pf.none) continue;
    const wg = run(fw('Weigh the scan'), { 'Plan the filing': pf, 'Parse configuration': parsed }, { statusCode: 200, body: { findings: [], mixed_script: [] } })[0].json;
    const g = run(fw('Go on with the filing'), { 'Weigh the scan': wg }, {}).map((i) => i.json);
    const todo = g.filter((x) => x.none !== true);
    const answers = todo.map(() => ({ data: { created: { success: true, issue: { id: 'f0', identifier: 'ROA-90', description: 'mangled' } } } }));
    creates += answers.length;
    if (todo.length > 0) filedIssue = { id: 'f0', identifier: 'ROA-90', title: todo[0].query.variables.title, description: 'mangled',
      attachments: { nodes: [{ url: PR + '5' }] }, relations: { nodes: [{ type: 'related', relatedIssue: { id: 'uuid-ROA-11' } }] } };
    const pl = run(fw('Plan the links'), { 'Go on with the filing': g, 'Create the issues': answers, 'Weigh the scan': wg }, answers).map((i) => i.json);
    const c = checked(pl, pl.filter((x) => x.none !== true).map(() => ({ data: { attach: { success: true }, relate: { success: true } } })));
    failures.push(endLook(c));
  }
  ok('three looks with the notice of a lost marker never written file one issue', creates === 1 && failures.length === 1, shown({ creates, failures }));
  const other = planFiling(linear([{ ...filedIssue, attachments: { nodes: [{ url: PR + '6' }] } }]), pickNotes([loopRow(10, 'ROA-11', 5, ['one'])], []));
  ok('a title alone, with another pull request attached, does not count as filed', other.create.length === 1, shown(other));
}

// The guard on labels.
ok('the conditions of the filing read the items they are given', conditionOf(W, 'Any notes?') === '$json.none !== true' && conditionOf(W, 'Anything to file?') === '$json.none !== true'
  && conditionOf(W, 'Any withheld?') === '$json.notices.length > 0' && conditionOf(W, 'Any to create?') === '$json.none !== true' && conditionOf(W, 'Any to link?') === '$json.none !== true');
ok('no node of Report found work puts on a label but at the create, or changes an existing issue', ![...codeNodeMap(W).values()].join('\n').match(/issueAddLabel|issueUpdate|issueRemoveLabel|commentCreate|issueLabelCreate/));

// ---------------------------------------------------------------- Read the notices

const R = 'read-the-notices.js';
const rn = codeNodes(R);
ok('Read the notices answers a local request through its own node, and holds no credential', missingEdges(R, [['Receive request', 0, 'Check the request'], ['Check the request', 0, 'Read the notices'],
  ['Read the notices', 0, 'Gather the notices'], ['Gather the notices', 0, 'Answer']]) === '' && graphOf(R).node('Receive request').parameters.options.ipWhitelist === '127.0.0.1,::1,172.16.0.0/12'
  && graphOf(R).node('Receive request').parameters.responseMode === 'responseNode' && !JSON.stringify(graphOf(R)).includes('credentials'));
ok('it reads Notices and writes nothing', graphOf(R).node('Read the notices').parameters.operation === 'get' && graphOf(R).node('Read the notices').parameters.dataTableId.cachedResultName === 'Notices'
  && !/insert|update|delete|upsert/.test(JSON.stringify(graphOf(R).node('Read the notices').parameters)));
for (const bad of [undefined, -1, 1.5, '3', null, true]) ok('a request with after ' + String(bad) + ' is refused', takes(() => run(rn('Check the request'), {}, [{ body: { after: bad } }])) !== '');
ok('a request with after 0 is taken', run(rn('Check the request'), {}, [{ body: { after: 0 } }])[0].json.after === 0);
const table = Array.from({ length: 503 }, (_, i) => ({ id: 600 - i, at: 'a', event: 'loop_fault', text: 't' + (600 - i), workflow: 'w', execution_id: '9', sent: false, seen: true, createdAt: 'x' }));
let g = run(rn('Gather the notices'), { 'Check the request': { after: 97 } }, table)[0].json;
ok('the notices after the id are given oldest first, at most 500, and it says there are more', g.notices.length === 500 && g.notices[0].id === 98 && g.notices[499].id === 597 && g.more === true, shown([g.notices.length, g.notices[0], g.more]));
ok('with only the columns the script reads', same(Object.keys(g.notices[0]), ['id', 'at', 'event', 'text', 'workflow', 'execution_id']));
g = run(rn('Gather the notices'), { 'Check the request': { after: 598 } }, table)[0].json;
ok('and no more when all are given', same(g.notices.map((n) => n.id), [599, 600]) && g.more === false);
g = run(rn('Gather the notices'), { 'Check the request': { after: 0 } }, [{}])[0].json;
ok('an empty table gives no notices', g.notices.length === 0 && g.more === false);

end();
