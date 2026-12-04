// One JSON line per event. Callers pass only fields chosen for logging:
// never a body, never issue text or model output.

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

export const silentLogger: Logger = () => undefined;
