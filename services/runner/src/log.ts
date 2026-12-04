// One JSON line per event. Callers pass ids, statuses, counts and durations
// only: never a prompt, a diff, a header value, a key or a token. The texts
// from elsewhere are the start of the message of an error that ends a
// request with 500, and what git wrote to its standard error when a git
// command of a merge or of the check of a settling run failed, at most 800
// bytes, from a local command that holds no credential. Either can name a
// path of the repository.

export type LogValue = string | number | boolean | null | readonly string[];
export type Logger = (event: string, fields?: Record<string, LogValue>) => void;

export function createLogger(sink: (line: string) => void): Logger {
  return (event, fields = {}) => {
    sink(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
  };
}

export const stdoutLogger: Logger = createLogger((line) => {
  process.stdout.write(`${line}\n`);
});

export const silentLogger: Logger = () => undefined;
