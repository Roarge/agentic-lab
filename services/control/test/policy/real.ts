// The real safety policy, for the tests in this folder only.

import { readFileSync } from 'node:fs';

import { loadPolicy, type Policy } from '../../src/policy.js';
import { POLICY_SCHEMA_PATH, REAL_POLICY_PATH } from '../helpers.js';

export const realPolicy: Policy = loadPolicy(REAL_POLICY_PATH, POLICY_SCHEMA_PATH);
export const REAL_POLICY_TEXT = readFileSync(REAL_POLICY_PATH, 'utf8');
