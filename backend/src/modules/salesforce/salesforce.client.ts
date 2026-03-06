import jsforce from 'jsforce';
import { env } from '../../config/env.js';

let connectionPromise: Promise<jsforce.Connection> | null = null;

export function getSalesforceConnection(): Promise<jsforce.Connection> {
  if (connectionPromise) {
    return connectionPromise;
  }

  connectionPromise = (async () => {
    const conn = new jsforce.Connection({ loginUrl: env.SF_LOGIN_URL });
    await conn.login(env.SF_USERNAME, `${env.SF_PASSWORD}${env.SF_SECURITY_TOKEN ?? ''}`);
    return conn;
  })();

  return connectionPromise;
}
