const pino = require('pino');

// In stdio MCP mode stdout is the protocol channel, so logs go to stderr (fd 2)
// as plain JSON. Otherwise: pretty in development, JSON in production.
const toStderr = process.env.MCP_STDIO === '1';
const isProd = process.env.NODE_ENV === 'production';

const logger = toStderr
    ? pino({ level: process.env.LOG_LEVEL || 'warn' }, pino.destination(2))
    : pino(
        isProd
            ? { level: process.env.LOG_LEVEL || 'info' }
            : {
                  level: process.env.LOG_LEVEL || 'debug',
                  transport: {
                      target: 'pino-pretty',
                      options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
                  },
              }
    );

module.exports = logger;
