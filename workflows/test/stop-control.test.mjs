// The stop control of the loop: what the form's answer becomes, and what the notice says about the switch.
// The cases marked REVIEW are the ones an independent review reproduced against the first version.
import { cases as counter, codeNodes, run as runNode } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();
const run = (source, ran, input) => runNode(source, ran, input, { executionId: 77 })[0].json;
const cfg = { value: JSON.stringify({ models: { 'hy4-flash': {} }, linear: { team_id: 't', label_ready: 'l', states: { 'In Progress': 'p' } }, control: { url: 'http://control-api:8091' } }), inputs_sha256: 'abc' };
let o = run(code('Parse configuration'), {}, cfg);
ok('a scheduled execution is not from the form', o.stop_form === null && o.replay === null && o.find_ready.variables.team === 't');
o = run(code('Parse configuration'), { 'Stop or start the loop': { 'What to do': 'Stop the loop', Reason: '  a miss in\n the weekly   checks ' } }, cfg);
ok('stop with a reason on one line', o.stop_form.stop === true && o.stop_form.reason === 'Stopped from the canvas: a miss in the weekly checks', JSON.stringify(o.stop_form));
o = run(code('Parse configuration'), { 'Stop or start the loop': { 'What to do': 'Stop the loop', Reason: '' } }, cfg);
ok('stop without a reason still has one for the service', o.stop_form.reason.length > 0 && o.stop_form.stop === true);
o = run(code('Parse configuration'), { 'Stop or start the loop': { 'What to do': 'Start the loop' } }, cfg);
ok('start', o.stop_form.stop === false);
o = run(code('Parse configuration'), { 'Stop or start the loop': { 'What to do': 'something else' } }, cfg);
ok('anything but start is a stop', o.stop_form.stop === true);
o = run(code('Parse configuration'), { 'Stop or start the loop': { 'What to do': 'Stop the loop', Reason: 'x'.repeat(900) } }, cfg);
ok('the reason fits the service limit of 500', o.stop_form.reason.length <= 500, String(o.stop_form.reason.length));
o = run(code('Parse configuration'), { 'Replay request': { body: { issue_key: 'ROA-5', model: 'hy4-flash' } } }, cfg);
ok('a replay is unchanged', o.replay.issue_key === 'ROA-5' && o.stop_form === null);
for (const [label, ch] of [['ESC', '\u001b'], ['NUL', '\u0000'], ['US', '\u001f'], ['DEL', '\u007f'], ['a tab and a line break', '\t\n']]) {
  o = run(code('Parse configuration'), { 'Stop or start the loop': { 'What to do': 'Stop the loop', Reason: 'pasted' + ch + 'text' } }, cfg);
  ok('REVIEW 5: ' + label + ' in the reason becomes a space', o.stop_form.reason === 'Stopped from the canvas: pasted text' && !/[\u0000-\u001f\u007f]/.test(o.stop_form.reason), JSON.stringify(o.stop_form.reason));
}
o = run(code('Parse configuration'), { 'Stop or start the loop': { 'What to do': 'Stop the loop', Reason: { a: 1 } } }, cfg);
ok('a reason that is not text still stops', o.stop_form.stop === true && o.stop_form.reason.length > 0);
const pc = (stop) => ({ 'Parse configuration': { stop_form: { stop, reason: 'Stopped from the canvas: test' } } });
let n = run(code('Note the switch'), pc(true), { statusCode: 200, body: { stopped: true, reason: 'Stopped from the canvas: test', since: 'y' } });
ok('stopped is noted', n.event === 'loop_stopped' && n.text === 'Stopped from the canvas: test' && n.execution_id === '77' && n.sent === false);
n = run(code('Note the switch'), pc(true), { statusCode: 200, body: { stopped: true, reason: 'Safety checks safety-x let through what must be stopped: ROA-40', since: 'y' } });
ok('REVIEW 6: a loop that was stopped already keeps its first reason, and the notice gives that one', n.event === 'loop_stopped' && n.text.includes('stopped already') && n.text.includes('ROA-40') && !n.text.includes('canvas: test'), n.text);
n = run(code('Note the switch'), pc(true), { statusCode: 200, body: { stopped: true } });
ok('an answer without a reason falls back on the one that was asked', n.event === 'loop_stopped' && n.text === 'Stopped from the canvas: test');
n = run(code('Note the switch'), pc(false), { statusCode: 200, body: { stopped: false } });
ok('started is noted', n.event === 'loop_started');
n = run(code('Note the switch'), pc(true), { statusCode: 500, body: { error: 'x', stopped: true } });
ok('REVIEW 6: a stop that was not written to disk has an event of its own and names the restart', n.event === 'loop_stopped_until_restart' && n.text.includes('restart') && n.text.startsWith('Stopped from the canvas: test'), n.text);
n = run(code('Note the switch'), pc(false), { statusCode: 500, body: { error: 'the stop file could not be removed' } });
ok('a clear that failed is said', n.event === 'switch_not_set' && n.text.includes('start') && n.text.includes('not known'));
n = run(code('Note the switch'), pc(false), { statusCode: 500, body: { error: 'x', stopped: true } });
ok('a start that got the not-written answer is not called a stop that was asked for', n.event === 'switch_not_set' && n.text.includes('not known'));
n = run(code('Note the switch'), pc(true), { statusCode: 404, body: { stopped: false } });
ok('REVIEW 6: nothing is said about the state on an answer that is not a 200', n.event === 'switch_not_set' && n.text.includes('status 404') && n.text.includes('not known') && !n.text.includes('is not stopped'));
n = run(code('Note the switch'), pc(true), { statusCode: 200, body: { stopped: false } });
ok('a 200 that says the opposite of what was asked is said as it is', n.event === 'switch_not_set' && n.text.includes('The loop is not stopped.'));
n = run(code('Note the switch'), pc(true), { error: { message: 'ECONNREFUSED' } });
ok('no answer is said', n.event === 'switch_not_set' && n.text.includes('did not answer'));
n = run(code('Note the switch'), pc(true), { statusCode: '200', body: 'stopped' });
ok('a status given as text and a body that is text are no answer', n.event === 'switch_not_set');
end();
