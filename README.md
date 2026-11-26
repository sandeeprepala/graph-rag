# KG-RAG E-Commerce Support

Graph-Enhanced Retrieval-Augmented Generation (KG-RAG) QA System for E-Commerce Customer Support.

## Setup & Run Instructions

### 1. Configure Neo4j Aura Database
Create or start a Neo4j Aura instance and copy its connection URI and credentials from the Aura console. Copy `.env.example` to `.env` and replace the placeholders, or put the values in `server/.env`:
```env
NEO4J_URI=neo4j+s://<your-instance-id>.databases.neo4j.io
NEO4J_USER=neo4j
NEO4J_PASSWORD=<your-aura-password>
NEO4J_DATABASE=neo4j
```
Use the exact URI and username shown for your instance; the database name for a standard Aura instance is usually `neo4j`. Confirm the instance is running in Aura. If traversal reports that no routing servers are available, verify the URI, instance status, and network access.

If you previously used credentials committed in this repository, rotate the Neo4j password in Aura and update your local `.env`.

### 2. Add LLM API Key (Gemini or OpenAI)
In `.env` or `server/.env`, set `LLM_PROVIDER` and your API key:
```env
LLM_PROVIDER=gemini
GEMINI_API_KEY=your_gemini_api_key_here
```
(If Google reports the key as leaked, revoke it in Google AI Studio, create a replacement key, and update `GEMINI_API_KEY`. Do not reuse the rejected key.)
*(If no API key is set, built-in intelligent fallback synthesis will handle responses).*

### 3. Install Dependencies
```bash
npm install
npm --prefix client install
```

### 4. Seed the Knowledge Graph
```bash
npm run seed
```

### 5. Run Server and Client
In terminal 1 (Server):
```bash
npm run server
```

In terminal 2 (Client):
```bash
npm run client
```

### 6. Benchmark Evaluation
To evaluate all 5 methods (`ours`, `llm_only`, `standard_rag`, `kg_only`, `hybrid`):
```bash
npm run evaluate
```
Or click the **Benchmark Evaluation** tab in the web user interface.
