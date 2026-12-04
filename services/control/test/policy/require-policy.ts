// Run before the policy tests by npm run test:policy. They hold
// policy/policy.yaml to account and mean nothing without it, so its absence
// is a failure with a plain message, never a silent pass.

import { existsSync } from 'node:fs';

import { REAL_POLICY_PATH } from '../helpers.js';

if (!existsSync(REAL_POLICY_PATH)) {
  process.stderr.write(
    'test:policy: policy/policy.yaml is not in this tree. These tests check the safety policy itself and cannot run without it. ' +
      'The policy arrives through a pull request that is merged by hand. The tests of the service run with npm test and do not need it.\n',
  );
  process.exit(1);
}
process.stdout.write('test:policy: policy/policy.yaml is present.\n');
