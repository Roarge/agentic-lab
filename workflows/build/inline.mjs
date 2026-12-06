#!/usr/bin/env node
// Prints a workflow source with each helper it names from workflows/src/lib/text.js written out in place, which is the
// form that goes to n8n's MCP server when the workflow is created or changed. Nothing is written to a file.
//
//   node workflows/build/inline.mjs workflows/src/issue-to-pull-request.js
import { readFileSync } from 'node:fs';
import { inlineSource } from './graph.mjs';

if (process.argv.length !== 3) {
  console.error('usage: node workflows/build/inline.mjs <workflow source>');
  process.exit(2);
}
process.stdout.write(inlineSource(readFileSync(process.argv[2], 'utf8')));
