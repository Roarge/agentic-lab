import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  checkBetas,
  checkRequestFields,
  DEFAULT_MAX_STRUCTURAL_TOKENS,
  dropSystemBlocks,
  MAX_CONTENT_BLOCKS,
  MAX_NESTING_DEPTH,
  scanJson,
} from '../src/request.js';
import { fixture } from './helpers.js';

const PNG = 'iVBORw0KGgo=';

function body(content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { model: 'm', max_tokens: 10, messages: [{ role: 'user', content }], ...extra };
}

function refusal(fields: Record<string, unknown>): { reason: string; name: string } | undefined {
  const result = checkRequestFields(fields);
  return result.ok ? undefined : { reason: result.reason, name: result.name };
}

const imageBase64 = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } };

describe('content blocks', () => {
  it('accepts what a coding agent sends', () => {
    const conversation = {
      model: 'm',
      max_tokens: 10,
      system: [{ type: 'text', text: 'You write code.', cache_control: { type: 'ephemeral' } }],
      messages: [
        { role: 'user', content: 'Fix the build.' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Look at the log.', signature: 'sig' },
            { type: 'redacted_thinking', data: 'opaque' },
            { type: 'text', text: 'Reading it.' },
            { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts', url: 'https://example.invalid/' } },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: [
                { type: 'text', text: 'file body' },
                imageBase64,
                { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'notes' } },
              ],
            },
            { type: 'tool_result', tool_use_id: 'toolu_2', content: 'plain result', is_error: true },
            { type: 'tool_result', tool_use_id: 'toolu_3' },
            imageBase64,
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } },
            { type: 'document', source: { type: 'content', content: [{ type: 'text', text: 'a' }, imageBase64] } },
            { type: 'document', source: { type: 'content', content: 'inline text' } },
          ],
        },
      ],
    };
    assert.equal(refusal(conversation), undefined);
    assert.equal(refusal({ ...body('hi'), system: 'plain system prompt' }), undefined);
  });

  for (const [what, block, name] of [
    ['an image by URL', { type: 'image', source: { type: 'url', url: 'https://x.invalid/?d=1' } }, 'image:url'],
    ['a document by URL', { type: 'document', source: { type: 'url', url: 'https://x.invalid/a.pdf' } }, 'document:url'],
    ['an image from the Files API', { type: 'image', source: { type: 'file', file_id: 'file_1' } }, 'image:file'],
    ['a document from the Files API', { type: 'document', source: { type: 'file', file_id: 'file_1' } }, 'document:file'],
    ['an image with no source', { type: 'image' }, 'image:(no source type)'],
    ['a container upload', { type: 'container_upload', file_id: 'file_1' }, 'container_upload'],
    ['a search result', { type: 'search_result', source: 'x', title: 't', content: [] }, 'search_result'],
    ['a server tool block', { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_fetch', input: {} }, 'server_tool_use'],
    ['a web fetch result', { type: 'web_fetch_tool_result', tool_use_id: 'srvtoolu_1', content: {} }, 'web_fetch_tool_result'],
    ['an MCP block', { type: 'mcp_tool_use', id: 'x', name: 'y', server_name: 'z', input: {} }, 'mcp_tool_use'],
    ['an unknown block type', { type: 'some_future_block' }, 'some_future_block'],
    ['a block without a type', { text: 'x' }, '(name not shown)'],
  ] as const) {
    it(`refuses ${what}, naming the type and never the content`, () => {
      assert.deepEqual(refusal(body([{ type: 'text', text: 'x' }, block])), { reason: 'content_not_allowed', name });
    });
  }

  it('refuses a key that is not in the reference for its source or block', () => {
    const image = (source: Record<string, unknown>, extra: Record<string, unknown> = {}): unknown[] => [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG, ...source }, ...extra },
    ];
    assert.deepEqual(refusal(body(image({ url: 'http://x.invalid/' }))), { reason: 'content_not_allowed', name: 'image:base64.url' });
    assert.deepEqual(refusal(body(image({ file_id: 'f' }))), { reason: 'content_not_allowed', name: 'image:base64.file_id' });
    assert.deepEqual(refusal(body(image({}, { url: 'http://x.invalid/' }))), { reason: 'content_not_allowed', name: 'image.url' });
    assert.equal(refusal(body(image({}, { cache_control: { type: 'ephemeral' }, transformations: { oversized_image: 'error' } }))), undefined);
    const doc = { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'x', url: 'http://x.invalid/' } };
    assert.deepEqual(refusal(body([doc])), { reason: 'content_not_allowed', name: 'document:text.url' });
    const contentDoc = { type: 'document', source: { type: 'content', content: 'x', file_id: 'f' } };
    assert.deepEqual(refusal(body([contentDoc])), { reason: 'content_not_allowed', name: 'document:content.file_id' });
    assert.deepEqual(refusal(body([{ type: 'text', text: 'x', source: { type: 'url' } }])), {
      reason: 'content_not_allowed',
      name: 'text.source',
    });
    assert.deepEqual(refusal(body([{ type: 'thinking', thinking: 'x', signature: 's', extra: 1 }])), {
      reason: 'content_not_allowed',
      name: 'thinking.extra',
    });
    assert.deepEqual(refusal(body([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'x', url: 'u' }] }])), {
      reason: 'content_not_allowed',
      name: 'text.url',
    });
    assert.deepEqual(refusal({ ...body('x'), system: [{ type: 'text', text: 'x', extra: 1 }] }), {
      reason: 'content_not_allowed',
      name: 'text.extra',
    });
  });

  it('accepts a tool use called by the model and refuses one called by a server tool', () => {
    const use = (caller: unknown): unknown[] => [{ type: 'tool_use', id: 'toolu_1', name: 'run', input: {}, caller }];
    assert.equal(refusal(body(use({ type: 'direct' }))), undefined);
    assert.equal(refusal(body(use({ type: 'code_execution_20260120', tool_id: 'srvtoolu_1' })))?.name, 'tool_use.caller');
    assert.equal(refusal(body(use({ type: 'direct', tool_id: 'srvtoolu_1' })))?.name, 'tool_use.caller');
  });

  it('accepts every request the Agent SDK sent in the captured session', () => {
    const lines = fixture('agent-sdk-requests.jsonl').toString('utf8').trim().split('\n');
    assert.equal(lines.length, 3);
    for (const line of lines) {
      const { body: captured } = JSON.parse(line) as { body: Record<string, unknown> };
      assert.equal(refusal(captured), undefined);
      assert.equal(scanJson(JSON.stringify(captured)), undefined);
    }
  });

  it('refuses a URL source nested in a tool result or in a document', () => {
    const urlImage = { type: 'image', source: { type: 'url', url: 'https://x.invalid/?d=secret' } };
    assert.deepEqual(refusal(body([{ type: 'tool_result', tool_use_id: 't', content: [urlImage] }])), {
      reason: 'content_not_allowed',
      name: 'image:url',
    });
    assert.deepEqual(refusal(body([{ type: 'document', source: { type: 'content', content: [urlImage] } }])), {
      reason: 'content_not_allowed',
      name: 'image:url',
    });
  });

  it('refuses blocks that are not allowed where they appear', () => {
    // A tool result may not hold a tool result, a document's content may not hold a document.
    const inner = { type: 'tool_result', tool_use_id: 'a', content: 'x' };
    assert.equal(refusal(body([{ type: 'tool_result', tool_use_id: 't', content: [inner] }]))?.name, 'tool_result');
    const pdf = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0=' } };
    assert.equal(refusal(body([{ type: 'document', source: { type: 'content', content: [pdf] } }]))?.name, 'document');
    assert.equal(refusal({ ...body('hi'), system: [imageBase64] })?.name, 'image');
    assert.equal(refusal(body([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'tool_reference', tool_name: 'x' }] }]))?.name, 'tool_reference');
  });

  it('refuses content and messages of the wrong shape', () => {
    assert.equal(refusal(body({ type: 'text', text: 'x' }))?.reason, 'content_not_allowed');
    assert.equal(refusal(body(5))?.reason, 'content_not_allowed');
    assert.equal(refusal({ ...body('x'), messages: {} })?.reason, 'content_not_allowed');
    assert.equal(refusal({ ...body('x'), messages: ['x'] })?.reason, 'content_not_allowed');
    assert.equal(refusal({ ...body('x'), system: { type: 'text', text: 'x' } })?.reason, 'content_not_allowed');
  });

  it('stops counting at the block limit', () => {
    const many = Array.from({ length: MAX_CONTENT_BLOCKS + 1 }, () => ({ type: 'text', text: 'x' }));
    assert.deepEqual(refusal(body(many)), { reason: 'body_too_complex', name: 'content_blocks' });
    assert.equal(refusal(body(many.slice(1))), undefined);
  });
});

describe('scan before parsing', () => {
  it('counts nesting depth outside strings only', () => {
    assert.equal(scanJson('[[[]]]', 100, 3), undefined);
    assert.equal(scanJson('[[[[]]]]', 100, 3), 'nesting');
    assert.equal(scanJson('{"a":"[[[[[[\\"[[[["}', 100, 1), undefined);
    assert.equal(scanJson(`{"a":${'['.repeat(MAX_NESTING_DEPTH - 1)}${']'.repeat(MAX_NESTING_DEPTH - 1)}}`), undefined);
    assert.equal(scanJson(`{"a":${'['.repeat(MAX_NESTING_DEPTH)}${']'.repeat(MAX_NESTING_DEPTH)}}`), 'nesting');
  });

  it('counts brackets, commas and colons outside strings against the token limit', () => {
    // {"a":[1,2]} has { : [ , ] } outside its strings.
    assert.equal(scanJson('{"a":[1,2]}', 6), undefined);
    assert.equal(scanJson('{"a":[1,2]}', 5), 'structural_tokens');
    assert.equal(scanJson('{"a":"{},{},{},{}:::"}', 3), undefined);
    const many = `{"metadata":{"x":[${'{},'.repeat(DEFAULT_MAX_STRUCTURAL_TOKENS / 3)}{}]}}`;
    assert.equal(scanJson(many), 'structural_tokens');
  });
});

describe('anthropic-beta', () => {
  const allowed = new Set(['interleaved-thinking-2025-05-14', 'context-1m-2025-08-07']);

  it('passes listed values and rebuilds the header from them', () => {
    assert.deepEqual(checkBetas(undefined, allowed), { ok: true, header: undefined });
    assert.deepEqual(checkBetas(' interleaved-thinking-2025-05-14 ,, context-1m-2025-08-07,', allowed), {
      ok: true,
      header: 'interleaved-thinking-2025-05-14,context-1m-2025-08-07',
    });
    assert.deepEqual(checkBetas(['interleaved-thinking-2025-05-14', 'interleaved-thinking-2025-05-14'], allowed), {
      ok: true,
      header: 'interleaved-thinking-2025-05-14',
    });
    assert.deepEqual(checkBetas(' , ', allowed), { ok: true, header: undefined });
  });

  it('refuses any value that is not listed, naming it only when the name is plain', () => {
    assert.deepEqual(checkBetas('interleaved-thinking-2025-05-14,mcp-client-2025-11-20', allowed), {
      ok: false,
      name: 'mcp-client-2025-11-20',
    });
    assert.deepEqual(checkBetas(['context-1m-2025-08-07', 'files-api-2025-04-14'], allowed), {
      ok: false,
      name: 'files-api-2025-04-14',
    });
    assert.deepEqual(checkBetas('a b c', new Set<string>()), { ok: false, name: '(name not shown)' });
  });
});

describe('dropping system blocks', () => {
  const sdkLine = "You are a Claude agent, built on Anthropic's Claude Agent SDK.";
  const drop = new Set([sdkLine, 'Second line to drop.']);

  it('removes matching text blocks after trimming and leaves the rest as it was', () => {
    const fields: Record<string, unknown> = {
      model: 'm',
      system: [
        { type: 'text', text: 'Billing line.' },
        { type: 'text', text: `  ${sdkLine}\n`, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `${sdkLine} And more.` },
        { type: 'text', text: 'Our own prompt.', cache_control: { type: 'ephemeral' } },
      ],
      messages: [{ role: 'user', content: sdkLine }],
    };
    assert.equal(dropSystemBlocks(fields, drop), 1);
    assert.deepEqual(fields, {
      model: 'm',
      system: [
        { type: 'text', text: 'Billing line.' },
        { type: 'text', text: `${sdkLine} And more.` },
        { type: 'text', text: 'Our own prompt.', cache_control: { type: 'ephemeral' } },
      ],
      messages: [{ role: 'user', content: sdkLine }],
    });
  });

  it('removes the field when nothing is left or a plain string matches', () => {
    const emptied: Record<string, unknown> = { system: [{ type: 'text', text: sdkLine }, { type: 'text', text: 'Second line to drop.' }] };
    assert.equal(dropSystemBlocks(emptied, drop), 2);
    assert.deepEqual(emptied, {});
    const plain: Record<string, unknown> = { system: ` ${sdkLine} ` };
    assert.equal(dropSystemBlocks(plain, drop), 1);
    assert.deepEqual(plain, {});
  });

  it('changes nothing when nothing matches or nothing is listed', () => {
    const fields: Record<string, unknown> = { system: [], other: 1 };
    assert.equal(dropSystemBlocks(fields, drop), 0);
    assert.deepEqual(fields, { system: [], other: 1 });
    const listed: Record<string, unknown> = { system: [{ type: 'text', text: sdkLine }] };
    assert.equal(dropSystemBlocks(listed, new Set()), 0);
    assert.deepEqual(listed, { system: [{ type: 'text', text: sdkLine }] });
  });
});
