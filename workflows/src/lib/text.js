// Helpers that the Code nodes of the workflows share. A Code node names the ones it uses with a line of its own,
//
//   // text.js: cut
//   // text.js: plainInert as plain
//
// and workflows/build/graph.mjs puts the helper's text in place of that line when the workflow is built, indented as the
// line is and under the name after "as" when one is given. The code in n8n therefore holds each helper written out and
// needs nothing from outside. Each helper below is one block, separated from the next by an empty line, and its text
// from "const" on is what a node gets. A comment inside a block goes with it.
//
// Some helpers use names that the node that names them has to define, or other helpers under given names. NEEDS at the
// end of this file lists them, and the build refuses a node that names a helper without what it needs: a name in
// "node" has to be declared in the node's own code, and each entry of "helpers" has to be a helper the node names,
// under that local name. ran also uses n8n's $, which every Code node has.
// The two plain helpers do different things. plainInert makes a text from a model safe to quote in GitHub and Linear:
// it takes out every character that hides or turns text, makes links, mentions and issue keys inert, puts it on one
// line and cuts it at 1000. plainName makes a person's name from Linear one line of at most 100 characters, with
// control and format characters turned into spaces.
//
// The words for each way a file can weaken a check are those of the control service's WEAKENED_CHECKS in
// services/control/src/decisions.ts, which a test holds equal to weakenedWays (D-077).

// A text is cut between two characters, never inside the pair of code units that writes one.
export const cut = (t, n) => { const s = String(t); const c = s.charCodeAt(n - 1); return s.slice(0, s.length > n && c >= 55296 && c <= 56319 ? n - 1 : n); };

export const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };

// The output of a node in this execution, its last when it ran more than once. In an execution that took over a review
// (D-092), a node that did not run here gives the output it had in the execution that handed the review over, which
// Pick one issue carries, and null when that execution did not run it either.
export const handed = (name) => {
  if (ran(name)) return $(name).last().json;
  const took = ran('Pick one issue') ? $('Pick one issue').first().json : null;
  const kept = took && took.takeover && took.takeover.handover && typeof took.takeover.handover === 'object' ? took.takeover.handover : {};
  return Object.prototype.hasOwnProperty.call(kept, name) ? kept[name] : null;
};

export const inert = (t) => String(t)
  .replace(/[<>]/g, ' ')
  .replace(/&(?=#?[A-Za-z0-9]+;)/g, '& ')
  .replace(/@(?=[A-Za-z0-9])/g, '@ ')
  .replace(/#(?=[0-9])/g, '# ')
  .replace(/\bGH-(?=[0-9])/gi, 'GH- ')
  .replace(/:\/\//g, ': //')
  .replace(/\bwww\.(?=[A-Za-z0-9])/gi, 'www. ')
  .replace(/!\[/g, '! [')
  .replace(/\](?=[(\[:])/g, '] ')
  .replace(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{0,9})-([0-9]+)/g, (m0, k, d) => (k.toUpperCase() !== team || m0.toUpperCase() === pick.issue.key ? m0 : k + '- ' + d));

export const plainInert = (t) => cut(inert(String(t).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u{2028}\u{2029}\p{Default_Ignorable_Code_Point}\p{Cf}\u{00ad}\u{034f}\u{0600}-\u{0605}\u{061c}\u{06dd}\u{070f}\u{0890}\u{0891}\u{08e2}\u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{206f}\u{3164}\u{fe00}-\u{fe0f}\u{feff}\u{ffa0}\u{fff0}-\u{fffb}\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu, '').replace(/[\s\p{Cc}]+/gu, ' ')).trim(), 1000);

export const shown = (p) => tick + cut(plain(p).split(tick).join("'"), 200) + tick;

// clean takes out what plainInert takes out, the same list, and keeps the lines and the spacing of a text, which a
// writer's note and a sketch need. keysInert breaks only the key of another issue of the team, as inert does, and leaves
// the rest of a text as it is, for text shown as code.

// Every control character but the line break and the tab, the line and paragraph separators, and every character that
// hides or turns text: the default-ignorable and format characters by their Unicode properties, and those of them that an
// older table of Unicode does not name yet.
export const clean = (t) => String(t).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u{2028}\u{2029}\p{Default_Ignorable_Code_Point}\p{Cf}\u{00ad}\u{034f}\u{0600}-\u{0605}\u{061c}\u{06dd}\u{070f}\u{0890}\u{0891}\u{08e2}\u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{206f}\u{3164}\u{fe00}-\u{fe0f}\u{feff}\u{ffa0}\u{fff0}-\u{fffb}\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu, '');

export const keysInert = (t) => String(t)
  .replace(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{0,9})-([0-9]+)/g, (m0, k, d) => (k.toUpperCase() !== team || m0.toUpperCase() === pick.issue.key ? m0 : k + '- ' + d));

export const plainName = (t) => cut(String(t).replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u{2028}\u{2029}]/gu, ' ').replace(/\s+/g, ' ').trim(), 100);

export const weakenedWays = {
  overrides_agreed_step: 'defines again a step that an agreed test uses, or ranks its own definition above the agreed one',
  changes_test_run: 'changes how tests are found, selected, run or reported',
  node_reaches_tests: 'makes code of the node or its credentials reach the tests or the test framework',
  loosens_existing_test: 'removes or loosens a test that was there before the change',
};

// The files of a diff git wrote, in order, each with its path, the lines its hunks add and the number of lines they delete.
// A file starts at every line that begins with "diff --git", so a header that cannot be read still ends the file before it.
// git quotes a path that holds a byte outside ASCII, a double quote, a backslash or a control character, with C-style
// escapes and octal bytes. Such a path is read back to its bytes and written as the runner writes the paths it lists: as
// UTF-8, with \xNN for a byte that is not part of a character, for each byte of U+FFFD and for a backslash (D-137). Given
// the list of paths the runner sent with the diff, a path that is not on it counts as not read. A file whose path was not
// read has the path null, and its lines are counted for no other file.
export const diffFiles = (diff, listed) => {
  const known = Array.isArray(listed) ? new Set(listed) : null;
  const hex = (b) => '\\x' + (b < 16 ? '0' : '') + b.toString(16);
  const width = (b) => (b < 128 ? 1 : b >= 194 && b <= 223 ? 2 : b >= 224 && b <= 239 ? 3 : b >= 240 && b <= 244 ? 4 : 0);
  const asText = (bytes) => {
    let out = '';
    let i = 0;
    while (i < bytes.length) {
      const n = width(bytes[i]);
      if (n === 1) { out += bytes[i] === 92 ? hex(92) : String.fromCharCode(bytes[i]); i += 1; continue; }
      let ch = null;
      if (n > 1 && i + n <= bytes.length) {
        try { ch = decodeURIComponent(bytes.slice(i, i + n).map((b) => '%' + b.toString(16)).join('')); } catch (e) { ch = null; }
      }
      if (ch === null || ch.charCodeAt(0) === 65533) {
        const w = ch === null ? 1 : n;
        for (let k = 0; k < w; k++) out += hex(bytes[i + k]);
        i += w;
        continue;
      }
      out += ch;
      i += n;
    }
    return out;
  };
  // The bytes of a text, or null when it holds half a pair of code units.
  const bytesOf = (t) => {
    let e = '';
    try { e = encodeURIComponent(t); } catch (x) { return null; }
    const out = [];
    for (let i = 0; i < e.length; i++) {
      if (e[i] === '%') { out.push(parseInt(e.slice(i + 1, i + 3), 16)); i += 2; } else out.push(e.charCodeAt(i));
    }
    return out;
  };
  const ESC = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  // A quoted path from its opening quote at start: its bytes and where it ends, or null.
  const unquote = (s, start) => {
    const bytes = [];
    let i = start + 1;
    while (i < s.length) {
      const c = s[i];
      if (c === '"') return { bytes, end: i + 1 };
      if (c === '\\') {
        const o = /^[0-3][0-7]{2}/.exec(s.slice(i + 1, i + 4));
        if (o) { bytes.push(parseInt(o[0], 8)); i += 4; continue; }
        if (!Object.prototype.hasOwnProperty.call(ESC, s[i + 1])) return null;
        bytes.push(ESC[s[i + 1]]);
        i += 2;
        continue;
      }
      const b = bytesOf(c.charCodeAt(0) >= 55296 && c.charCodeAt(0) <= 56319 ? s.slice(i, i + 2) : c);
      if (b === null) return null;
      bytes.push(...b);
      i += c.charCodeAt(0) >= 55296 && c.charCodeAt(0) <= 56319 ? 2 : 1;
    }
    return null;
  };
  // The path after the change, from what follows "diff --git ".
  const pathOf = (rest) => {
    let b = null;
    if (rest.startsWith('"')) {
      const a = unquote(rest, 0);
      if (!a || rest[a.end] !== ' ') return null;
      const tail = rest.slice(a.end + 1);
      if (tail.startsWith('"')) { const q = unquote(tail, 0); b = q && q.end === tail.length ? q.bytes : null; } else b = bytesOf(tail);
    } else if (rest.includes('"')) {
      const at = rest.indexOf(' "');
      const q = at < 0 ? null : unquote(rest, at + 1);
      b = q && q.end === rest.length && rest.startsWith('a/') ? q.bytes : null;
    } else {
      // Both sides the same path, as without renames, even when the path holds " b/". Otherwise the last " b/" splits them.
      const half = (rest.length - 5) / 2;
      const same = Number.isInteger(half) && half > 0 && rest.startsWith('a/') && rest.slice(2 + half) === ' b/' + rest.slice(2, 2 + half);
      const m = same ? null : /^a\/.+ b\/(.+)$/.exec(rest);
      b = bytesOf(same ? 'b/' + rest.slice(2, 2 + half) : (m ? 'b/' + m[1] : ''));
    }
    if (!b || b.length < 3 || b[0] !== 98 || b[1] !== 47) return null;
    const path = asText(b.slice(2));
    return known && !known.has(path) ? null : path;
  };
  const files = [];
  let file = null;
  let inHunk = false;
  for (const line of String(diff).split('\n')) {
    if (line.startsWith('diff --git')) {
      file = { path: line.startsWith('diff --git ') ? pathOf(line.slice(11)) : null, added: [], deleted: 0 };
      files.push(file);
      inHunk = false;
      continue;
    }
    if (!file) continue;
    if (line.startsWith('@@')) { inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith('+')) file.added.push(line.slice(1));
    else if (line.startsWith('-')) file.deleted += 1;
  }
  return files;
};

// Whether a run ended for want of an answer from its model's provider (D-146): the harness did not complete, the proxy
// forwarded at least one request, and the last request it logged, by its id, got no answer. No response, a timeout, 408,
// 429 and every 5xx, 529 among them, count. A refused key, a request refused for what it held and an answered request do
// not. The proxy drops the oldest entries of a long log, so its last entry is still there.
export const unanswered = (usage, result) => {
  const u = usage && typeof usage === 'object' ? usage : {};
  const r = u.requests && typeof u.requests === 'object' ? u.requests : {};
  if (result && typeof result === 'object' && result.outcome === 'completed') return false;
  if (!(typeof r.forwarded === 'number' && r.forwarded >= 1) || !Array.isArray(u.log)) return false;
  const last = u.log.filter((e) => e && typeof e === 'object' && Number.isFinite(Number(e.id))).reduce((a, e) => (a === null || Number(e.id) > Number(a.id) ? e : a), null);
  if (last === null) return false;
  const s = last.status;
  // A request with no response has the status null. An entry without the key says nothing either way.
  return s === null || s === 408 || s === 429 || (typeof s === 'number' && s >= 500 && s <= 599)
    || (Array.isArray(last.flags) && last.flags.includes('upstream_timeout'));
};

// What each helper needs from the node that names it. Not a helper, and the build reads it as a plain object. team is
// the team key of the issue's tracker, pick the output of Pick one issue and tick a backtick.
export const NEEDS = {
  cut: {},
  ran: {},
  handed: { helpers: { ran: 'ran' } },
  inert: { node: ['team', 'pick'] },
  plainInert: { helpers: { cut: 'cut', inert: 'inert' } },
  shown: { node: ['tick'], helpers: { cut: 'cut', plain: 'plainInert' } },
  clean: {},
  keysInert: { node: ['team', 'pick'] },
  plainName: { helpers: { cut: 'cut' } },
  weakenedWays: {},
  diffFiles: {},
  unanswered: {},
};
