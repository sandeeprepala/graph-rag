# KG-RAG E-Commerce Support

Graph-Enhanced Retrieval-Augmented Generation (KG-RAG) QA & Personalized E-Commerce Platform for Customer Support, inspired by **arXiv:2509.14267** (*Graph-Enhanced Retrieval-Augmented Question Answering for E-Commerce Customer Support*) and powered by the **Amazon Electronics** product metadata and customer reviews datasets (`dataset/meta_Electronics.jsonl` & `dataset/Electronics.jsonl`), **Neo4j**, **MongoDB**, **MiniSearch (BM25)**, **Sentence Transformers (`all-MiniLM-L6-v2`)**, and **Gemini / OpenAI**.

*(Note: Customer reviews represent user-reported experiences and suggestions, and are not equivalent to verified historical support tickets.)*

See [PROJECT_GUIDE.md](./PROJECT_GUIDE.md) for full architecture, schema, and research details.

Google Drive link - https://drive.google.com/drive/folders/1h9cF0yTAofV3xl-PJ6dTtoZOsnYTjhM0?usp=sharing  ( contains all details about this project )

## Quick Start

### 1. Configure Environment
- `MONGODB_URI` & `JWT_SECRET` for customer authentication, cart, and simulated orders (MongoDB Atlas or local MongoDB).
- `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD` for Neo4j Aura.
- `GEMINI_API_KEY` or `OPENAI_API_KEY` for LLM synthesis.
```env
NEO4J_URI=neo4j+s://<your-instance-id>.databases.neo4j.io
NEO4J_USER=neo4j
NEO4J_PASSWORD=<your-aura-password>
NEO4J_DATABASE=neo4j
LLM_PROVIDER=gemini
GEMINI_API_KEY=<your-gemini-api-key>
```

### 2. Install Dependencies
```bash
npm install
npm --prefix client install
```

### 3. Run Offline Knowledge Processing
```bash
npm run preprocess      # Streams metadata & reviews -> server/data/processed/
npm run validate        # Verify data quality, node/rel counts & evidence samples
npm run index           # Generates/updates persisted all-MiniLM-L6-v2 embeddings
npm run seed            # Batched ingestion into Neo4j Aura
npm run benchmark:gen   # Generates 100 verifiable benchmark questions
```

### 4. Run Server, Client & Tests
```bash
npm test                # Run automated unit/integration tests
npm run server          # Start Express API (http://localhost:5000)
npm run client          # Start React UI (http://localhost:3000)
npm run evaluate                  # Run 5-method benchmark evaluation
npm run evaluate:personalization  # Run personalization retrieval evaluation
```
