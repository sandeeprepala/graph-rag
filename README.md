# KG-RAG E-Commerce Support

Graph-Enhanced Retrieval-Augmented Generation (KG-RAG) QA System for E-Commerce Customer Support.

## Setup & Run Instructions

### 1. Configure Neo4j Aura Database
Create a free Neo4j Aura Instance or use existing credentials. Update `server/.env`:
```env
NEO4J_URI=neo4j+s://8f767200.databases.neo4j.io
NEO4J_USER=8f767200
NEO4J_PASSWORD=5xSc2f-CDBYb4P_uiYGTfDwUMtHUnhFFewZ5UYOoT08
NEO4J_DATABASE=8f767200
```

### 2. Add LLM API Key (Gemini or OpenAI)
In `server/.env`, set `LLM_PROVIDER` and your API key:
```env
LLM_PROVIDER=gemini
GEMINI_API_KEY=your_gemini_api_key_here
```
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
