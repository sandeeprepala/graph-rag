import neo4j from 'neo4j-driver';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const uri = process.env.NEO4J_URI || 'neo4j+s://8f767200.databases.neo4j.io';
const user = process.env.NEO4J_USER || process.env.NEO4J_USERNAME || '8f767200';
const password = process.env.NEO4J_PASSWORD || '5xSc2f-CDBYb4P_uiYGTfDwUMtHUnhFFewZ5UYOoT08';
const database = process.env.NEO4J_DATABASE || '8f767200';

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
