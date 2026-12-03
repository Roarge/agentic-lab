// One JSON line per event. Callers pass ids, statuses, counts and durations
// only: never a prompt, a diff, a header value, a key or a token.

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
