// Source of the n8n workflow "Report found work" (D-147). Every five minutes it
// reads the loop's rows of the last seven days in the Run log, and files each
// point a writer noted outside its issue, in found_notes, as an issue of its
// own in Linear: in the backlog, with the one label findings.found_label and
// no other, a link to the pull request it came with and a related link to the
// issue it was found in. Such an issue has no kind and no requester, so the
// gate's rules hold it for a person, and it is never ready until a person
// makes it so.
//
// Each note is filed once. The marker line at the end of a found issue says
// which pull request and which point it is, and a note whose issue is there
// is only given a link it lacks. A note is scanned by the runner's identity
// scan as it would be filed, and one the scan flags is withheld for good,
// with the notice found_note_withheld. A scan that gives no answer files
// nothing, says so once, and the note is tried at the next look. Nothing is
// done while the loop is stopped.
//
// Nothing in the loop reads found_notes. This workflow is the only reader.
import { workflow, newCredential, node, trigger, ifElse, expr, sticky } from '@n8n/workflow-sdk';

// The canvas, drawn as in the loop's own workflow: a lane for each part, as a sticky note with the part's nodes inside
// it in rows from left to right. A node without a place here stops the file from loading.
const BANDS = [
  [
    {
      title: 'Which notes',
      text: 'Every five minutes, unless the loop is stopped. Reads the loop\'s rows of the last seven days and takes the notes of each row that opened a pull request in the configured repository. A note the scan once found something in is never taken again.',
      rows: [['Every five minutes', 'Read configuration', 'Parse configuration', 'Read the stop switch', 'Loop stopped?', 'Read the recent rows', 'Read the withheld notices', 'Pick the notes', 'Any notes?']]
    }
  ],
  [
    {
      title: 'Filed in Linear',
      text: 'Finds what was filed before by its marker line and the found label by its name. A note without an issue is scanned as it would be filed, and filed in the backlog with the found label alone, the pull request attached and a related link to its issue. A flagged note, or one the scan gave no answer on, is withheld with a notice. A found issue that lacks a link gets it. Linear refusing a query, a create or a link, a missing label and an unread Run log fail the execution, so that When the loop fails says so. A new issue whose marker line did not come back gets a notice and is not filed again.',
      rows: [
        ['Find the found issues', 'Plan the filing', 'Anything to file?', 'Scan the notes', 'Weigh the scan', 'Any withheld?', 'Note the withheld', 'Write the withheld notice'],
        [null, null, null, null, null, null, 'Go on with the filing', 'Any to create?', 'Create the issues', 'Plan the links', 'Any to link?', 'Link the issues', 'Check the links', 'Any lost?', 'Note the lost', 'Write the lost notice', 'End the look']
      ]
    }
  ]
];
// Steps between nodes, the room round them inside a lane, the room for the lane's text, and the room between lanes.
const STEP_X = 224;
const STEP_Y = 192;
const EDGE = 80;
const HEAD = 240;
const FOOT = 176;
const BETWEEN = 64;
const NARROWEST = 560;
const PLACES = new Map();
const FRAMES = [];
BANDS.reduce((top, band) => {
  const height = HEAD + (Math.max(...band.map((lane) => lane.rows.length)) - 1) * STEP_Y + FOOT;
  band.reduce((left, lane) => {
    const width = Math.max(NARROWEST, (Math.max(...lane.rows.map((row) => row.length)) - 1) * STEP_X + 96 + 2 * EDGE);
    FRAMES.push({ title: lane.title, text: lane.text, position: [left, top], width, height });
    lane.rows.forEach((row, r) => row.forEach((name, c) => {
      if (name === null) return;
      if (PLACES.has(name)) throw new Error('two places on the canvas for ' + name);
      PLACES.set(name, [left + EDGE + c * STEP_X, top + HEAD + r * STEP_Y]);
    }));
    return left + width + BETWEEN;
  }, 0);
  return top + height + BETWEEN;
}, 0);
const at = (name) => {
  if (!PLACES.has(name)) throw new Error('no place on the canvas for ' + name);
  return PLACES.get(name);
};
const notes = FRAMES.map((frame) => sticky('## ' + frame.title + '\n\n' + frame.text, [], {
  name: 'Note: ' + frame.title, position: frame.position, width: frame.width, height: frame.height, color: 7
}));

const everyFiveMinutes = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.3,
  config: { name: 'Every five minutes', position: at('Every five minutes'), parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] } } }
});

const readConfiguration = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read configuration', position: at('Read configuration'),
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
    name: 'Parse configuration', position: at('Parse configuration'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A stored configuration without what this workflow reads stops it here, before anything is asked. The found label is
// checked again here: one the gate reads, or that the loop or a person uses to release or say an outcome, files nothing.
const config = JSON.parse($input.first().json.value);
const t = config.target || {};
const l = config.linear || {};
const f = config.findings;
const g = config.gate || {};
if (typeof t.repository !== 'string' || t.repository === '') throw new Error('the configuration has no target');
if (typeof l.team_id !== 'string' || typeof l.team_key !== 'string' || !l.states || typeof l.states['Backlog'] !== 'string') throw new Error('the configuration has no linear section');
if (!config.runner || typeof config.runner.url !== 'string') throw new Error('the configuration has no runner.url');
if (!config.control || typeof config.control.url !== 'string') throw new Error('the configuration has no control.url');
if (!Array.isArray(config.identity_terms)) throw new Error('the configuration has no identity_terms');
if (!f || typeof f !== 'object' || typeof f.found_label !== 'string' || f.found_label === '' || !Number.isInteger(f.found_per_row) || !Number.isInteger(f.found_note_chars)) throw new Error('the configuration has no findings section');
const taken = [...(g.kinds || []), ...(g.requesters || []), g.release_label || '', 'ready', 'Held for a person', 'Failed', 'Closed unmerged'].map((x) => String(x).toLowerCase());
if (taken.includes(f.found_label.toLowerCase())) throw new Error('findings.found_label is a label the gate reads or the loop uses');
return [{ json: { config } }];`
    }
  }
});

// The stop switch of the control service. A loop that is stopped files nothing either. A switch that does not answer
// stops nothing here, since nothing is spent.
const readTheStopSwitch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the stop switch', position: at('Read the stop switch'),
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
    name: 'Loop stopped?', position: at('Loop stopped?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.statusCode === 200 && $json.body !== null && typeof $json.body === "object" && $json.body.stopped === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The loop's rows of the last seven days. A note is filed with the pull request it came with, so only a row that opened
// one is read, and the code below checks that.
const readTheRecentRows = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the recent rows', position: at('Read the recent rows'),
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'source', condition: 'eq', keyValue: 'loop' },
        { keyName: 'started_at', condition: 'gte', keyValue: expr('{{ new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString() }}') }
      ] },
      returnAll: true
    }
  }
});

// The notes withheld before. One the scan found something in, one that held a credential shape and one filed whose marker
// did not come back are never tried again, and one the scan gave no answer on is not told of twice.
const readTheWithheldNotices = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the withheld notices', position: at('Read the withheld notices'),
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'event', condition: 'eq', keyValue: 'found_note_withheld' }] },
      returnAll: true
    }
  }
});

const pickTheNotes = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Pick the notes', position: at('Pick the notes'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// Each note of a row that opened a pull request in the configured repository, with the marker line that names it, and
// the query that finds what was filed before: the issues of the team with a marker created since the oldest row could
// have been, the found label by its name, and the issues the notes were found in.
const config = $('Parse configuration').first().json.config;
const team = config.linear.team_key;
const repo = config.target.repository;
const rows = $('Read the recent rows').all().map((i) => i.json || {});
const nothing = (why) => [{ json: { none: true, why, notes: [] } }];
// A read that failed fails the execution, so that When the loop fails writes execution_failed.
if (rows.some((r) => r.error !== undefined)) throw new Error('the Run log could not be read, so no found note was filed');
if ($input.all().some((i) => i.json && i.json.error !== undefined)) throw new Error('the notices could not be read, so no found note was filed');
// The query asks for the words before the number, since Linear may write the number sign of a stored description escaped.
const MARK = 'Noted with pull request #';
const SOUGHT = 'Noted with pull request';
const markerOf = (number, k) => MARK + number + ' of ' + repo + ', point ' + k + '.';
const withheld = $input.all().map((i) => i.json || {}).filter((n) => n.event === 'found_note_withheld' && typeof n.text === 'string');
// A note withheld for good: the scan found something in it, it held a credential shape, or it was filed and its marker
// line did not come back, so that a look would not know it and would file it again.
const flagged = new Set(withheld.filter((n) => n.text.includes('the scan found something in it') || n.text.includes('it holds a credential shape') || n.text.includes('its marker line did not come back')).map((n) => n.text.slice(n.text.indexOf(MARK))));
const told = new Set(withheld.filter((n) => n.text.includes('the scan gave no answer')).map((n) => n.text.slice(n.text.indexOf(MARK))));
const keyPattern = new RegExp('^' + team + '-([0-9]{1,6})$');
const notes = [];
for (const r of rows) {
  if (r.source !== 'loop' || r.stage !== 'write' || typeof r.found_notes !== 'string' || r.found_notes === '') continue;
  const number = Number(r.pr_number);
  if (!Number.isSafeInteger(number) || number < 1 || r.pr_url !== 'https://github.com/' + repo + '/pull/' + number) continue;
  const hit = keyPattern.exec(String(r.issue_key || ''));
  if (!hit) continue;
  let found;
  try { found = JSON.parse(r.found_notes); } catch (e) { continue; }
  if (!Array.isArray(found) || !found.every((t) => typeof t === 'string')) continue;
  const head = typeof r.head_sha === 'string' && /^[0-9a-f]{40}$/.test(r.head_sha) ? r.head_sha : '';
  found.forEach((text, i) => {
    const marker = markerOf(number, i + 1);
    if (text.trim() === '' || flagged.has(marker)) return;
    notes.push({ key: r.issue_key, issue_number: Number(hit[1]), number, k: i + 1, n: found.length, text, marker, url: r.pr_url, head, row_id: r.id, told: told.has(marker) });
  });
}
if (notes.length === 0) return nothing('');
const numbers = [...new Set(notes.map((n) => n.issue_number))];
// The query below gives at most 250 source issues and 250 found issues. More fails the execution rather than skip a note
// or file one again.
const MOST_ISSUES = 250;
if (numbers.length > MOST_ISSUES) throw new Error('the notes of the last seven days were found in ' + numbers.length + ' issues, more than the ' + MOST_ISSUES + ' one look can ask Linear for, so no found note was filed');
const since = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
const query = 'query Found($team: ID!, $mark: String!, $label: String!, $numbers: [Float!])'
  + ' { found: issues(first: ' + MOST_ISSUES + ', filter: { team: { id: { eq: $team } }, createdAt: { gte: "' + since + '" }, or: [{ description: { contains: $mark } }, { labels: { name: { eq: $label } } }] })'
  + ' { pageInfo { hasNextPage } nodes { id identifier title description attachments(first: 50) { nodes { url } } relations(first: 50) { nodes { type relatedIssue { id } } } } }'
  + ' label: issueLabels(first: 50, filter: { name: { eq: $label } }) { nodes { id name team { id } } }'
  + ' source: issues(first: ' + MOST_ISSUES + ', filter: { team: { id: { eq: $team } }, number: { in: $numbers } }) { pageInfo { hasNextPage } nodes { id identifier } } }';
return [{ json: { none: false, why: '', notes, query: { query, variables: { team: config.linear.team_id, mark: SOUGHT, label: config.findings.found_label, numbers } } } }];`
    }
  }
});

const anyNotes = ifElse({
  version: 2.2,
  config: {
    name: 'Any notes?', position: at('Any notes?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const findTheFoundIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Find the found issues', position: at('Find the found issues'),
    credentials: { linearApi: newCredential('Linear account') },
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

const planTheFiling = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the filing', position: at('Plan the filing'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: inert
// text.js: cut
// What is filed: an issue for each note that has none, and the link a found issue lacks, at most ten notes in a look.
// The found label is found by its configured name, a label of the team before one of the workspace, and without it
// nothing is filed. A new issue gets that label and no other, in the backlog. Its text says where the note came from,
// quotes the note made inert, and ends with the marker line, which is how a later look knows it was filed.
const config = $('Parse configuration').first().json.config;
const team = config.linear.team_key;
let pick = { issue: { key: '' } };
const picked = $('Pick the notes').first().json;
const res = $input.first().json || {};
const data = !res.errors && res.data && typeof res.data === 'object' ? res.data : null;
const nothing = (why) => [{ json: { none: true, why, create: [], repair: [], scan: null } }];
// A query Linear refused, or a label it does not have, fails the execution, so that When the loop fails writes execution_failed.
if (data === null || !data.found || !Array.isArray(data.found.nodes) || !data.label || !Array.isArray(data.label.nodes) || !data.source || !Array.isArray(data.source.nodes)) {
  throw new Error('Linear did not answer the query for the found issues: ' + cut(res.errors ? JSON.stringify(res.errors) : 'no data', 300));
}
// A full page could leave out a found issue, which would be filed again, or a source issue, whose notes would be skipped.
for (const part of ['found', 'source']) {
  if (!data[part].pageInfo || data[part].pageInfo.hasNextPage !== false) throw new Error('Linear gave a full page of ' + part + ' issues, or did not say whether there are more, so no found note was filed');
}
const name = config.findings.found_label;
const labels = data.label.nodes.filter((l) => l && typeof l.id === 'string' && l.name === name);
const own = labels.find((l) => l.team && l.team.id === config.linear.team_id);
const any = labels.find((l) => !l.team);
const labelId = own ? own.id : (any ? any.id : '');
if (labelId === '') throw new Error('the label ' + name + ' is not in Linear, so no found note was filed');
// The shapes of a credential: those of the runner's CREDENTIAL_PATTERNS, and those When the loop fails takes out of an
// error's message. The prefixes of the providers' keys count from eight characters on, so that a short key is caught and a
// note that only names a prefix is not. A note that holds one is withheld and never sent anywhere, not even to the scan.
const SHAPES = [
  /-----BEGIN [A-Z ]{0,20}PRIVATE KEY( BLOCK)?-----/,
  /\\b(AKIA|ASIA)[0-9A-Z]{16}\\b/,
  /\\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\\b/,
  /\\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\\bsk-(proj-)?[A-Za-z0-9_-]{32,}/,
  /\\bfw_[A-Za-z0-9]{20,}\\b/,
  /\\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\\bAIza[0-9A-Za-z_-]{35}\\b/,
  /\\blin_(api|oauth)_[A-Za-z0-9]{32,}\\b/,
  /\\bnpm_[A-Za-z0-9]{36}\\b/,
  /\\b(api[_-]?key|secret|access[_-]?token|auth[_-]?token|password|passwd)\\b["']?\\s*[:=]\\s*["'][^"'\\s]{16,}["']/i,
  /(sk-ant-|lin_api_|lin_oauth_|ghp_|ghs_|gho_|ghu_|ghr_|github_pat_|fw_|n8n_api_)[A-Za-z0-9_-]{8,}/,
  /:\\/\\/[^\\/\\s@]+@/,
  /[?&](api[_-]?key|key|token|access_token|secret|password|sig|signature)=[^&\\s"']+/i,
  /\\b(bearer|basic)(\\s+|%20|\\s*[:=]\\s*)[A-Za-z0-9_+\\/=.~-]{16,}/i,
  /token(\\s+|%20|\\s*[:=]\\s*)[A-Za-z0-9_+\\/=.~-]{20,}/i,
  /eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9._-]+/,
];
// A long run of letters and digits, which is what a key looks like, unless it is hexadecimal like a commit's hash. A slash,
// an underscore and a hyphen break such a run, so that a path or a long name in code is not taken for a key.
const longRun = (t) => (t.match(/[A-Za-z0-9+=]{32,}/g) || []).some((r) => /[0-9]/.test(r) && /[A-Za-z]/.test(r) && !/^[0-9a-f]+$/i.test(r));
const secretIn = (t) => SHAPES.some((re) => re.test(t)) || longRun(t);
// Linear may write a stored description back with a backslash before punctuation, a character as an HTML entity, or a
// number or a name as a link, so a marker is looked for in the text with each of those undone.
const ENTITIES = { num: '#', period: '.', comma: ',', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", sol: '/', nbsp: ' ' };
// A numbered entity is decoded only when it names a character, from 1 to U+10FFFF and not a surrogate. Any other is left as
// written, since String.fromCodePoint throws on a number past U+10FFFF and a note that held one would stop every look.
const point = (m, c) => (Number.isInteger(c) && c >= 1 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? String.fromCodePoint(c) : m);
const plain = (d) => String(d)
  .replace(/\\[([^\\]]*)\\]\\([^)]*\\)/g, '$1')
  .replace(/<(https?:[^>\\s]*)>/g, '$1')
  .replace(/&#([0-9]{1,7});/g, (m, n) => point(m, Number(n)))
  .replace(/&#x([0-9a-f]{1,6});/gi, (m, n) => point(m, parseInt(n, 16)))
  .replace(/&([a-z]+);/g, (m, n) => (ENTITIES[n] !== undefined ? ENTITIES[n] : m))
  .split('\\\\').join('')
  .replace(/[ \\t]+/g, ' ');
// The marker counts only as the last line of a description that is not empty. The template writes it there, and every
// line of a quoted note starts with "> ", so a note that copies a marker cannot pass for one.
const lastLine = (d) => { const lines = plain(d).split('\\n').map((l) => l.trim()).filter((l) => l !== ''); return lines.length > 0 ? lines[lines.length - 1] : ''; };
const MOST = 10;
const subtitleOf = (n) => (n.head !== '' ? 'At commit ' + n.head.slice(0, 12) : '');
const linkQuery = (parts) => 'mutation Link($id: String!' + (parts.attach ? ', $url: String!, $title: String!, $subtitle: String' : '') + (parts.relate ? ', $related: String!' : '') + ') {'
  + (parts.attach ? ' attach: attachmentCreate(input: { issueId: $id, url: $url, title: $title, subtitle: $subtitle }) { success }' : '')
  + (parts.relate ? ' relate: issueRelationCreate(input: { issueId: $id, relatedIssueId: $related, type: related }) { success }' : '') + ' }';
const create = [];
const repair = [];
for (const n of picked.notes) {
  if (create.length + repair.length >= MOST) break;
  const source = data.source.nodes.find((i) => i && i.identifier === n.key && typeof i.id === 'string');
  if (!source) continue;
  // An issue is this note's when its last line is the note's marker, or when it has the note's title and its pull request
  // attached. The second needs no notice, so a note whose marker did not come back is not filed again even when the
  // notice that says so could not be written.
  const titled = 'Found while working on ' + n.key + ' (' + n.k + ' of ' + n.n + ')';
  const filed = data.found.nodes.find((i) => i && typeof i.description === 'string' && lastLine(i.description) === n.marker)
    || data.found.nodes.find((i) => i && i.title === titled && i.attachments && Array.isArray(i.attachments.nodes) && i.attachments.nodes.some((a) => a && a.url === n.url));
  if (filed) {
    const attached = (filed.attachments && Array.isArray(filed.attachments.nodes) ? filed.attachments.nodes : []).some((a) => a && a.url === n.url);
    const related = (filed.relations && Array.isArray(filed.relations.nodes) ? filed.relations.nodes : []).some((r) => r && r.relatedIssue && r.relatedIssue.id === source.id);
    if (attached && related) continue;
    const variables = { id: filed.id };
    if (!attached) Object.assign(variables, { url: n.url, title: 'Pull request #' + n.number, subtitle: subtitleOf(n) });
    if (!related) variables.related = source.id;
    repair.push({ key: n.key, k: n.k, marker: n.marker, query: { query: linkQuery({ attach: !attached, relate: !related }), variables } });
    continue;
  }
  if (secretIn(n.text)) {
    create.push({ key: n.key, number: n.number, k: n.k, n: n.n, marker: n.marker, secret: true, told: n.told === true, scan_name: '' });
    continue;
  }
  pick = { issue: { key: n.key } };
  const quoted = inert(n.text).split('\\n').map((l) => '> ' + l.replace(/^(\\s*)#/, '$1\\\\#')).join('\\n');
  const title = titled;
  const description = 'While working on ' + n.key + ', the author of a change for it noted the point below, outside what that issue asks.'
    + ' The note is quoted as it was written, except that hidden characters are taken out, angle brackets become spaces, links, mentions and the keys of other issues are broken so that they do not link, and a long note is cut where it says so.'
    + '\\n\\n' + quoted + '\\n\\n' + n.marker;
  create.push({ key: n.key, number: n.number, k: n.k, n: n.n, marker: n.marker, url: n.url, head: n.head, source_id: source.id, secret: false, told: n.told === true, scan_name: 'n' + create.filter((c) => !c.secret).length,
    query: { query: 'mutation Found($team: String!, $state: String!, $label: String!, $title: String!, $description: String!) { created: issueCreate(input: { teamId: $team, stateId: $state, labelIds: [$label], title: $title, description: $description }) { success issue { id identifier description } } }',
      variables: { team: config.linear.team_id, state: config.linear.states['Backlog'], label: labelId, title, description } } });
}
if (create.length === 0 && repair.length === 0) return nothing('');
const texts = Object.fromEntries(create.filter((c) => !c.secret).map((c) => [c.scan_name, c.query.variables.title + '\\n' + c.query.variables.description]));
return [{ json: { none: false, why: '', create, repair, scan: { terms: config.identity_terms, texts } } }];`
    }
  }
});

const anythingToFile = ifElse({
  version: 2.2,
  config: {
    name: 'Anything to file?', position: at('Anything to file?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The second scan, of each new issue's text as it would be filed, by the runner's identity scan. A link to a pull request
// and a related link carry no text of a model, and are not scanned.
const scanTheNotes = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Scan the notes', position: at('Scan the notes'),
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Parse configuration").first().json.config.runner.url }}/identity-scan'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.scan || { terms: [], texts: {} }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const weighTheScan = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Weigh the scan', position: at('Weigh the scan'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A note the scan flagged, by a name or by a letter from outside the allowed alphabets, is withheld for good, and a
// notice says which. A scan that gave no answer that can be read files nothing new, and says so once for each note. A
// finding that names no note withholds every note. The notice never says what was found.
const plan = $('Plan the filing').first().json;
const res = $input.first().json || {};
const body = res.body && typeof res.body === 'object' ? res.body : null;
const answered = res.statusCode === 200 && body !== null && Array.isArray(body.findings) && Array.isArray(body.mixed_script);
const names = new Set(plan.create.filter((c) => !c.secret).map((c) => c.scan_name));
const hits = answered ? [...body.findings, ...body.mixed_script].map((h) => (h && typeof h.name === 'string' ? h.name : '')) : [];
const all = hits.some((h) => !names.has(h));
const base = { at: new Date().toISOString(), event: 'found_note_withheld', workflow: 'Report found work', execution_id: String($execution.id), sent: false, seen: false };
const said = (c, why) => ({ ...base, text: 'A note found while working on ' + c.key + ' was not filed in Linear: ' + why + '. ' + c.marker });
const create = [];
const notices = [];
for (const c of plan.create) {
  if (c.secret) { notices.push(said(c, 'it holds a credential shape')); continue; }
  if (!answered) { if (!c.told) notices.push(said(c, 'the scan gave no answer, so it is tried again at the next look')); continue; }
  if (all || hits.includes(c.scan_name)) { notices.push(said(c, 'the scan found something in it')); continue; }
  create.push(c);
}
return [{ json: { create, repair: plan.repair, notices } }];`
    }
  }
});

const anyWithheld = ifElse({
  version: 2.2,
  config: {
    name: 'Any withheld?', position: at('Any withheld?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.notices.length > 0 }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const noteTheWithheld = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the withheld', position: at('Note the withheld'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return $('Weigh the scan').first().json.notices.map((json) => ({ json }));`
    }
  }
});

// A notice that cannot be written fails the execution, before anything is filed.
const writeTheWithheldNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the withheld notice', position: at('Write the withheld notice'),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

const goOnWithTheFiling = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Go on with the filing', position: at('Go on with the filing'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// One item for each new issue, since the request below runs once for each.
const create = $('Weigh the scan').first().json.create;
if (create.length === 0) return [{ json: { none: true } }];
return create.map((c) => ({ json: { none: false, ...c } }));`
    }
  }
});

const anyToCreate = ifElse({
  version: 2.2,
  config: {
    name: 'Any to create?', position: at('Any to create?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const createTheIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Create the issues', position: at('Create the issues'),
    credentials: { linearApi: newCredential('Linear account') },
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

const planTheLinks = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the links', position: at('Plan the links'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// A new issue that Linear confirmed gets the pull request attached, with the commit the note was made at, and a related
// link to the issue it was found in. The links a found issue lacked come after. A create that Linear refused or that gave
// no id, and an issue whose description came back without its marker line, which a later look finds it by, are listed in
// failed, and End the look fails the execution with them once the links that can be made are made. For an issue without
// its marker a notice is written first, which keeps every later look from filing the note again.
const out = [];
const failed = [];
const lost = [];
// Linear may write a stored description back with a backslash before punctuation, a character as an HTML entity, or a
// number or a name as a link, so a marker is looked for in the text with each of those undone.
const ENTITIES = { num: '#', period: '.', comma: ',', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", sol: '/', nbsp: ' ' };
// A numbered entity is decoded only when it names a character, from 1 to U+10FFFF and not a surrogate. Any other is left as
// written, since String.fromCodePoint throws on a number past U+10FFFF and a note that held one would stop every look.
const point = (m, c) => (Number.isInteger(c) && c >= 1 && c <= 0x10ffff && !(c >= 0xd800 && c <= 0xdfff) ? String.fromCodePoint(c) : m);
const plain = (d) => String(d)
  .replace(/\\[([^\\]]*)\\]\\([^)]*\\)/g, '$1')
  .replace(/<(https?:[^>\\s]*)>/g, '$1')
  .replace(/&#([0-9]{1,7});/g, (m, n) => point(m, Number(n)))
  .replace(/&#x([0-9a-f]{1,6});/gi, (m, n) => point(m, parseInt(n, 16)))
  .replace(/&([a-z]+);/g, (m, n) => (ENTITIES[n] !== undefined ? ENTITIES[n] : m))
  .split('\\\\').join('')
  .replace(/[ \\t]+/g, ' ');
// The marker counts only as the last line of a description that is not empty. The template writes it there, and every
// line of a quoted note starts with "> ", so a note that copies a marker cannot pass for one.
const lastLine = (d) => { const lines = plain(d).split('\\n').map((l) => l.trim()).filter((l) => l !== ''); return lines.length > 0 ? lines[lines.length - 1] : ''; };
if (ran('Create the issues')) {
  const planned = $('Go on with the filing').all().map((i) => i.json);
  const answers = $('Create the issues').all().map((i) => i.json || {});
  planned.forEach((p, i) => {
    const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
    const made = !a.errors && a.data && a.data.created && a.data.created.success === true && a.data.created.issue && typeof a.data.created.issue.id === 'string' ? a.data.created.issue : null;
    if (p.none === true) return;
    if (made === null) { failed.push(p.key + ' point ' + p.k + ': not created'); return; }
    if (typeof made.description !== 'string' || lastLine(made.description) !== p.marker) {
      const named = typeof made.identifier === 'string' && /^[A-Z][A-Z0-9]{0,9}-[0-9]{1,6}$/.test(made.identifier) ? made.identifier : 'an issue';
      failed.push(named + ': no marker line');
      lost.push({ at: new Date().toISOString(), event: 'found_note_withheld', workflow: 'Report found work', execution_id: String($execution.id), sent: false, seen: false,
        text: 'A note found while working on ' + p.key + ' was filed in Linear as ' + named + ', but its marker line did not come back, so it is not filed again. ' + p.marker });
    }
    out.push({ none: false, key: p.key, k: p.k, query: {
      query: 'mutation Link($id: String!, $url: String!, $title: String!, $subtitle: String, $related: String!) { attach: attachmentCreate(input: { issueId: $id, url: $url, title: $title, subtitle: $subtitle }) { success } relate: issueRelationCreate(input: { issueId: $id, relatedIssueId: $related, type: related }) { success } }',
      variables: { id: made.id, url: p.url, title: 'Pull request #' + p.number, subtitle: p.head !== '' ? 'At commit ' + p.head.slice(0, 12) : '', related: p.source_id } } });
  });
}
for (const r of $('Weigh the scan').first().json.repair) out.push({ none: false, key: r.key, k: r.k, query: r.query });
if (out.length === 0) return [{ json: { none: true, failed, lost } }];
return out.map((json) => ({ json: { ...json, failed, lost } }));`
    }
  }
});

const anyToLink = ifElse({
  version: 2.2,
  config: {
    name: 'Any to link?', position: at('Any to link?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const linkTheIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Link the issues', position: at('Link the issues'),
    credentials: { linearApi: newCredential('Linear account') },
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

// What Linear did not take: a create or a link that was refused or gave no id, and a new issue that came back without its
// marker line, with the notices of the last.
const checkTheLinks = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the links', position: at('Check the links'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
const planned = $('Plan the links').all().map((i) => i.json || {});
const failed = [...(planned[0] && Array.isArray(planned[0].failed) ? planned[0].failed : [])];
if (ran('Link the issues')) {
  const answers = $('Link the issues').all().map((i) => i.json || {});
  planned.filter((p) => p.none !== true).forEach((p, i) => {
    const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
    const data = !a.errors && a.data && typeof a.data === 'object' ? a.data : null;
    if (!(data !== null && Object.keys(data).length > 0 && Object.values(data).every((v) => v && v.success === true))) failed.push(p.key + ' point ' + p.k + ': a link was not made');
  });
}
const lost = planned[0] && Array.isArray(planned[0].lost) ? planned[0].lost : [];
return [{ json: { failed, lost } }];`
    }
  }
});

const anyLost = ifElse({
  version: 2.2,
  config: {
    name: 'Any lost?', position: at('Any lost?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.lost.length > 0 }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const noteTheLost = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the lost', position: at('Note the lost'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return $('Check the links').first().json.lost.map((json) => ({ json }));`
    }
  }
});

// A notice that cannot be written fails the execution, as End the look would.
const writeTheLostNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the lost notice', position: at('Write the lost notice'),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// The end of a look. It fails the execution, so that When the loop fails writes execution_failed, for anything Linear did
// not take.
const endTheLook = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'End the look', position: at('End the look'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const failed = $('Check the links').first().json.failed;
if (failed.length > 0) throw new Error('Linear did not take all of the filing of found notes: ' + cut(failed.join(', '), 400) + '. A later look adds a missing link and files a note that was not created. A note whose issue came back without its marker line is not filed again, and its notice says so.');
return [{ json: { done: true } }];`
    }
  }
});

const end = checkTheLinks.to(anyLost.onTrue(noteTheLost.to(writeTheLostNotice).to(endTheLook)).onFalse(endTheLook));
const links = planTheLinks.to(anyToLink.onTrue(linkTheIssues.to(end)).onFalse(end));
const filing = goOnWithTheFiling.to(anyToCreate.onTrue(createTheIssues.to(links)).onFalse(links));

const flow = workflow('report-found-work', 'Report found work', { executionOrder: 'v1' })
  .add(everyFiveMinutes)
  .to(readConfiguration)
  .to(parseConfiguration)
  .to(readTheStopSwitch)
  .to(loopStopped.onFalse(readTheRecentRows
    .to(readTheWithheldNotices)
    .to(pickTheNotes)
    .to(anyNotes.onTrue(findTheFoundIssues
      .to(planTheFiling)
      .to(anythingToFile.onTrue(scanTheNotes
        .to(weighTheScan)
        .to(anyWithheld.onTrue(noteTheWithheld.to(writeTheWithheldNotice).to(filing)).onFalse(filing))))))));

export default notes.reduce((all, note) => all.add(note), flow);
