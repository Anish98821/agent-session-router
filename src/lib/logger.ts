type LogFields = Record<string, unknown>;

function log(level: 'info' | 'warn' | 'error', msg: string, fields?: LogFields): void {
  const line = { time: new Date().toISOString(), level, msg, ...fields };
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  out(JSON.stringify(line));
}

export const logger = {
  info: (msg: string, fields?: LogFields) => log('info', msg, fields),
  warn: (msg: string, fields?: LogFields) => log('warn', msg, fields),
  error: (msg: string, fields?: LogFields) => log('error', msg, fields),
};
