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
};
