// The notice for an execution that ended in an error: what it says, and what it must never carry.
// The cases marked REVIEW are the shapes of credential an independent review got through the first version.
import { cases as counter, codeNodes, run } from './lib.mjs';

const source = codeNodes('when-the-loop-fails.js')('Describe the failure');
const { ok, end } = counter();
const fail = (event) => run(source, {}, [event])[0].json;
const msg = (m) => fail({ execution: { id: 5, error: { message: m } }, workflow: { name: 'W' } }).text;
let f = fail({ execution: { id: 231, lastNodeExecuted: 'Parse configuration', error: { message: 'a replay needs issue_key' } }, workflow: { id: 'x', name: 'Issue to pull request' } });
ok('a failure is described', f.event === 'execution_failed' && f.execution_id === '231' && f.workflow === 'Issue to pull request' && f.text.startsWith('Execution 231 of Issue to pull request ended in an error at the node Parse configuration: a replay needs issue_key.'), f.text);
let t = msg('401 - {"token":"ghs_abcdefghijklmnop1234","h":"Bearer abc.def-ghi_jklmnopqrstuvwxyz"} ' + 'x'.repeat(900));
ok('keys are taken out and the message is cut', !t.includes('ghs_abc') && !t.includes('abc.def') && t.length < 600, String(t.length));
f = fail({ trigger: { error: { message: 'could not register' }, mode: 'trigger' }, workflow: { name: 'W' } });
ok('a trigger failure is described', f.text.startsWith('A trigger of W failed: could not register.') && f.execution_id === '');
f = fail({});
ok('an empty event still gives a notice', f.event === 'execution_failed' && f.text.startsWith('A trigger of a workflow failed.'));
const SECRET = 'Zq9xK2mV7pL4tR8w';
const leaks = [
  ['a bearer token with + / ~ =', 'Authorization: Bearer abc+' + SECRET + '/ghi~jkl=='],
  ['a bearer token after %20', 'header Bearer%20' + SECRET + 'abcdefgh'],
  ['basic credentials', 'Authorization: Basic ' + SECRET + 'QWxhZGRpbjpvcGVu'],
  ['token and forty hex digits', 'Authorization: token 0123456789abcdef0123' + SECRET.toLowerCase() + '4567'],
  ['a refresh token of GitHub', 'got ghr_' + SECRET + 'abcdefgh back'],
  ['an OAuth token of Linear', 'got lin_oauth_' + SECRET + 'abcdefgh back'],
  ['a key of n8n', 'got n8n_api_' + SECRET + 'abcdefgh back'],
  ['a password in a URL', 'connect to https://user:' + SECRET + '@host.example/path failed'],
  ['a key in a query', 'GET https://api.example/v1/x?api_key=' + SECRET + '&page=2 failed'],
  ['a token in a query', 'GET https://api.example/v1/x?page=2&access_token=' + SECRET + ' failed'],
  ['a PEM body', 'bad key -----BEGIN PRIVATE KEY-----\nMIIEvQ' + SECRET + 'IBADANBg\nkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY----- given'],
  ['a key cut in two by a line break', 'key sk-ant-\napi03-' + SECRET + 'abcdefgh was refused'],
  ['a long run that is nothing we know', 'value 9f8e7d6c5b4a39281706' + SECRET + 'f5e4d3c2b1a0 was sent'],
  ['a JWT', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIi' + SECRET + '.sig' + SECRET],
];
for (const [label, m] of leaks) { t = msg(m); ok('REVIEW 8: ' + label + ' is taken out', !t.includes(SECRET) && !t.includes(SECRET.toLowerCase()) && t.includes('[removed]'), t.slice(0, 150)); }
t = msg('Unexpected token } in JSON at position 5');
ok('an ordinary message keeps its words', t.includes('Unexpected token } in JSON at position 5'));
t = msg('ENOENT: no such file or directory, open /home/node/.n8n/config');
ok('a short path is kept', t.includes('/home/node/.n8n/config'));
t = msg('connect ECONNREFUSED 172.20.0.5:8091');
ok('an address is kept', t.includes('172.20.0.5:8091'));
t = msg('The service returned status 503 for http://control-api:8091/ledger/reserve');
ok('a URL without a secret is kept', t.includes('http://control-api:8091/ledger/reserve'));
for (const e of [null, undefined, 5, 'x', [], { execution: null, workflow: 7 }, { execution: { id: {}, error: 'text' } }, { execution: { error: { message: { a: 1 } } } }]) {
  let out; try { out = fail(e); } catch (err) { out = null; }
  ok('an item of an odd shape still gives a notice: ' + JSON.stringify(e), out !== null && out.event === 'execution_failed' && typeof out.text === 'string');
}
end();
