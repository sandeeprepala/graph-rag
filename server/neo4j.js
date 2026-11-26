import neo4j from 'neo4j-driver';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const uri = process.env.NEO4J_URI?.trim();
const user = (process.env.NEO4J_USER || process.env.NEO4J_USERNAME)?.trim();
const password = process.env.NEO4J_PASSWORD?.trim();
const database = process.env.NEO4J_DATABASE?.trim() || 'neo4j';

const missingSettings = [
  !uri && 'NEO4J_URI',
  !user && 'NEO4J_USER',
  !password && 'NEO4J_PASSWORD',
].filter(Boolean);

if (missingSettings.length > 0) {
  throw new Error(
    `Missing Neo4j configuration: ${missingSettings.join(', ')}. Set these in the project .env or server/.env file.`
  );
}

export const driver = neo4j.driver(uri, neo4j.auth.basic(user, password));

export async function runCypher(query, params = {}) {
  const sessionOptions = database ? { database } : {};
  const session = driver.session(sessionOptions);
  try {
    const result = await session.run(query, params);
    return result.records;
  } finally {
    await session.close();
  }
}

export async function closeDriver() {
  await driver.close();
}
