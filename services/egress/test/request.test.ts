import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkBetas, checkRequestFields, MAX_CONTENT_BLOCKS, MAX_NESTING_DEPTH, nestsTooDeep } from '../src/request.js';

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

describe('nesting depth', () => {
  it('counts brackets outside strings only', () => {
    assert.equal(nestsTooDeep('[[[]]]', 3), false);
    assert.equal(nestsTooDeep('[[[[]]]]', 3), true);
    assert.equal(nestsTooDeep('{"a":"[[[[[[\\"[[[["}', 1), false);
    assert.equal(nestsTooDeep(`{"a":${'['.repeat(MAX_NESTING_DEPTH - 1)}${']'.repeat(MAX_NESTING_DEPTH - 1)}}`), false);
    assert.equal(nestsTooDeep(`{"a":${'['.repeat(MAX_NESTING_DEPTH)}${']'.repeat(MAX_NESTING_DEPTH)}}`), true);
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
