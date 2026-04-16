import { WinstonModule } from 'nest-winston';
import * as winston from 'winston';
import * as path from 'path';

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.splat(),
  winston.format.json(),
);

const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.printf(
    ({
      timestamp,
      level,
      message,
      stack,
      ...metadata
    }: {
      timestamp: string;
      level: string;
      message: string;
      stack?: string;
      [key: string]: any;
    }) => {
      let log = `${timestamp} [${level}]: ${message} `;

      if (Object.keys(metadata).length > 0) {
        log += JSON.stringify(metadata);
      }

      if (stack) {
        log += `\n${stack}`;
      }

      return log;
    },
  ),
);

export const loggerConfig = {
  transports: [
    new winston.transports.Console({
      level: process.env.LOG_LEVEL || 'info',
      format: consoleFormat,
    }),
    new winston.transports.File({
      filename: path.join(process.cwd(), 'logs', 'error.log'),
      level: 'error',
      format: logFormat,
      maxsize: 5242880, // 5MB
      maxFiles: 5,
    }),
    new winston.transports.File({
      filename: path.join(process.cwd(), 'logs', 'combined.log'),
      level: 'debug',
      format: logFormat,
      maxsize: 5242880, // 5MB
      maxFiles: 10,
    }),
  ],
};

export const winstonLogger = WinstonModule.createLogger(loggerConfig);

export default winstonLogger;
