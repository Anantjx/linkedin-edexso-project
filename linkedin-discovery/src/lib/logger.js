const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function safeString(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ');
}

function prettyLine(entry) {
  const { ts, level, msg, ...fields } = entry;
  const extras = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${safeString(value)}`)
    .join(' ');
  return `${ts} ${level.toUpperCase().padEnd(5)} ${safeString(msg)}${extras ? ` ${extras}` : ''}`;
}

export function createLogger({ format = 'pretty', level = 'info' } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  const emit = (levelName, message, fields = {}) => {
    if (LEVELS[levelName] < threshold) return;
    const entry = { ts: new Date().toISOString(), level: levelName, msg: message, ...fields };
    const line = format === 'json' ? JSON.stringify(entry) : prettyLine(entry);
    const stream = levelName === 'error' || levelName === 'warn' ? process.stderr : process.stdout;
    stream.write(`${line}\n`);
  };

  const logger = {
    debug: (message, fields) => emit('debug', message, fields),
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
    child: (bindings = {}) => {
      const bind = (levelName) => (message, fields = {}) => emit(levelName, message, { ...bindings, ...fields });
      return {
        debug: bind('debug'),
        info: bind('info'),
        warn: bind('warn'),
        error: bind('error'),
        child: (extra = {}) => logger.child({ ...bindings, ...extra })
      };
    }
  };
  return logger;
}

export function serializeError(error) {
  if (!error) return null;
  return {
    name: error.name ?? 'Error',
    message: String(error.message ?? error),
    code: error.code,
    statusCode: error.statusCode
  };
}

export const noopLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return noopLogger;
  }
};
