// Entry point. Configuration comes from the environment and holds no secret.

import { resolveBindAddress } from './bind.js';
import { loadConfig } from './config.js';
import { httpDocker, imageExists, ping } from './docker.js';
import { stdoutLogger as log } from './log.js';
import { ModelTable } from './models.js';
import { Runner } from './runner.js';
import { createServer } from './server.js';
import { Store } from './store.js';

function fail(message: string): never {
  log('startup_failed', { message });
  process.exit(1);
}

let config;
try {
  config = loadConfig(process.env);
} catch (err) {
  fail(err instanceof Error ? err.message : 'bad configuration');
}

// config/generated/loop-config.json, which the image bakes in at /app/config, beside /app/dist/src/main.js.
const MODEL_TABLE = new URL('../../config/loop-config.json', import.meta.url);
let models;
try {
  models = ModelTable.read(MODEL_TABLE, config.upstreamProviders);
} catch (err) {
  fail(err instanceof Error ? err.message : 'the model table could not be used');
}
log('model_table', { inputs_sha256: models.inputsSha256 ?? null });

const docker = httpDocker(config.dockerUrl);
for (let i = 0; i < 60 && !(await ping(docker)); i++) await new Promise((r) => setTimeout(r, 1000));
if (!(await ping(docker))) fail('the Docker API is not reachable');
for (const image of new Set([config.harnessImage, config.egressImage, config.npmImage, config.verifyImage])) {
  if (!(await imageExists(docker, image))) log('image_missing', { image });
}

const store = new Store(config.dataDir);
await store.load();
const runner = new Runner(config, docker, store, log, models);
await runner.recover();

let address: string;
try {
  address = await resolveBindAddress(config.bind);
} catch (err) {
  fail(err instanceof Error ? err.message : 'RUNNER_BIND could not be used');
}
const server = createServer(runner, config.allowedUpstreamHosts, log);
server.listen(config.listenPort, address, () => {
  log('listening', { address, port: config.listenPort, workspaces: store.workspaces.size, runs: store.runs.size });
});

const stop = (signal: string): void => {
  log('stopping', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.once('SIGTERM', () => {
  stop('SIGTERM');
});
process.once('SIGINT', () => {
  stop('SIGINT');
});
