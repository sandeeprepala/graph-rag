import neo4j from 'neo4j-driver';
import { config } from './config.js';

const { uri, user, password, database } = config.neo4j;

const missingSettings = [
  !uri && 'NEO4J_URI',
  !user && 'NEO4J_USER',
  !password && 'NEO4J_PASSWORD',
].filter(Boolean);

export const isNeo4jConfigured = missingSettings.length === 0;

export const driver = isNeo4jConfigured
  ? neo4j.driver(uri, neo4j.auth.basic(user, password), {
      connectionTimeout: 10000,
      maxConnectionLifetime: 30 * 60 * 1000,
    })
  : null;

export function formatNeo4jError(err) {
  const msg = err?.message || String(err);
  if (/routing servers available|failed to connect|econnrefused|enotfound|timed out/i.test(msg)) {
    return `Neo4j Aura instance is unreachable (${msg}). Verify NEO4J_URI, network access, and confirm your Aura instance is running (free Aura instances pause automatically after inactivity).`;
  }
  if (/unauthorized|authentication|credentials/i.test(msg)) {
    return `Neo4j authentication failed (${msg}). Verify NEO4J_USER and NEO4J_PASSWORD in .env or server/.env.`;
  }
  return msg;
}

export async function verifyConnectivity() {
  if (!isNeo4jConfigured || !driver) {
    return {
      ok: false,
      error: `Missing Neo4j configuration: ${missingSettings.join(', ')}. Set these in .env or server/.env.`,
    };
  }
  try {
    await driver.verifyConnectivity({ database });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: formatNeo4jError(err) };
  }
}

export async function runCypher(query, params = {}) {
  if (!isNeo4jConfigured || !driver) {
    throw new Error(
      `Missing Neo4j configuration: ${missingSettings.join(', ')}. Set these in the project .env or server/.env file.`
    );
  }
  const sessionOptions = database ? { database } : {};
  const session = driver.session(sessionOptions);
  try {
    const result = await session.run(query, params);
    return result.records;
  } catch (err) {
    throw new Error(formatNeo4jError(err));
  } finally {
    await session.close();
  }
}

export async function closeDriver() {
  if (driver) {
    await driver.close();
  }
}
