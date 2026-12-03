// One JSON line per event. Callers pass only fields chosen for logging: never
// a body, never a header value. The key is held in a Secret, which serialises
// to a fixed marker even if it were passed here by mistake.

export type LogValue = string | number | boolean | null | readonly string[];
export type LogSink = (line: string) => void;

export type Logger = (event: string, fields?: Record<string, LogValue>) => void;

export function createLogger(sink: LogSink): Logger {
  return (event, fields = {}) => {
    sink(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
  };
}

export const stdoutSink: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};
