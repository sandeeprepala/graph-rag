# Project Guide: Graph-Enhanced RAG for E-Commerce Customer Support (`kg-rag-ecommerce`)

## 1. Project Introduction & Problem Statement
E-commerce customer support requires answering highly specific questions about product compatibility, replacement part numbers, technical specifications, warranties, and troubleshooting. Standard Large Language Models (LLMs) suffer from hallucinations and lack catalog-specific knowledge, while standard vector RAG systems struggle with multi-hop relational queries (e.g., *"Does part X replace Y and fit brand Z?"*). This project implements a **Knowledge Graph-Enhanced Retrieval-Augmented Generation (KG-RAG)** system that grounds LLM answers in both structured Neo4j graph facts and hybrid document retrieval.

## 2. Research Paper Reference
- **Title:** *Graph-Enhanced Retrieval-Augmented Question Answering for E-Commerce Customer Support*
- **Author:** Piyushkumar Patel
- **Reference:** [arXiv:2509.14267](https://arxiv.org/abs/2509.14267)

## 3. Proposed Solution & Objectives
- Ingest real-world e-commerce metadata (`dataset/meta_Electronics.jsonl` and `dataset/Electronics.jsonl`) using streaming preprocessing.
- Construct a Neo4j Knowledge Graph capturing products, brands, categories, product models, part numbers, features, specifications, connectors, protocols, warranties, reviews, issues, and solutions with provenance (`source_asin`, `evidence`).
- Combine **2-hop KG subgraph retrieval** with **hybrid document retrieval** (BM25 sparse + Sentence Transformer dense semantic search) in parallel.
- Experimentally compare the proposed **Graph-Enhanced RAG** (`ours`) against four baselines: `llm_only`, `standard_rag`, `kg_only`, and `hybrid`.

## 4. Technology Stack
| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| Backend API | Node.js (ESM), Express | REST endpoints (`/api/ask`, `/api/evaluate`, `/api/feedback`, `/api/stats`, `/api/health`) |
| Knowledge Graph | Neo4j Aura, Cypher | Persistent graph storage, uniqueness constraints, 2-hop subgraph traversal |
| Sparse Retrieval | MiniSearch | BM25 lexical search (preserves exact model & part numbers) |
| Dense Retrieval | `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`) | Local 384-dim Sentence Transformer embeddings + cosine similarity (no paid API required) |
| LLM Synthesis | Google Gemini (`gemini-2.5-flash`) / OpenAI (`gpt-4o-mini`) | Grounded answer generation (with deterministic rule-based fallback if no key is set) |
| Frontend UI | React 18, Vite, `react-force-graph-2d`, `lucide-react` | Interactive QA interface, subgraph visualization (with fullscreen), and benchmark dashboard |

## 5. System Architecture
```mermaid
flowchart TD
    subgraph Offline["Offline Knowledge Processing"]
        RAW["Raw Amazon Appliances JSONL (285 MB)"] --> PRE["Streaming Preprocess (server/preprocess.js)"]
        PRE --> ENT["Entities & Relationships (JSON)"]
        PRE --> DOC["Document Passages (JSON)"]
        ENT --> SEED["Batched Neo4j Ingestion (server/seed.js)"]
        DOC --> EMB["Sentence Transformer Embeddings (server/indexEmbeddings.js)"]
    end

    subgraph Online["Online Query Processing"]
        Q["Customer Query"] --> QU["Query Understanding (Entities + 5-Class Intent)"]
        QU --> PAR1["2-Hop Neo4j Subgraph Retrieval"]
        QU --> PAR2["Hybrid Retrieval: BM25 + Dense Cosine"]
        PAR1 --> FUSE["Context Fusion (KG Ground Truth + Docs)"]
        PAR2 --> FUSE
        FUSE --> LLM["LLM Answer Synthesis (Gemini / OpenAI / Fallback)"]
        LLM --> RES["Grounded Response + Subgraph + Sources"]
    end
```

## 6. Dataset Description & Preprocessing Workflow
- **Product Metadata Source:** Amazon Electronics metadata (`./dataset/meta_Electronics.jsonl`, `3,000` records).
- **Customer Reviews Source:** Amazon Electronics reviews (`./dataset/Electronics.jsonl`, `5,092` records). *Note: Customer reviews represent user-reported experiences and suggestions, and are NOT equivalent to verified historical support tickets.*
- **Streaming Selection (`server/preprocess.js`):** Streams both JSONL files line-by-line via `readline`, selects the top `MAX_PRODUCTS` (`2000`) high-quality products, and associates up to `MAX_REVIEWS_PER_PRODUCT` (`10`) informative reviews per `parent_asin`.
- **Normalization & Provenance:** Normalizes brand aliases, model/part identifiers, connectors (`USB-C`, `HDMI`, etc.), protocols (`Bluetooth`, `Wi-Fi`, `USB-PD`), and category hierarchies. Every relationship stores `source_asin`, `source_type`, `source_review_id`, `evidence`, `confidence`, and `verified_purchase`.
- **Outputs:** Stored in `server/data/processed/` (`products.json`, `reviews.json`, `documents.json`, `relationships.json`, `entities.json`, `manifest.json`).

## 7. Knowledge Graph Schema
- **Node Labels:** `Product` (unique `parent_asin`), `Brand`, `Category`, `ProductModel`, `PartNumber`, `Feature`, `Specification`, `Connector`, `Protocol`, `Warranty`, `Review` (unique `review_id`), `Issue`, `Solution`.
- **Relationships (with full provenance):**
  - `(Product)-[:HAS_BRAND]->(Brand)`
  - `(Product)-[:BELONGS_TO]->(Category)` & `(Category)-[:SUBCATEGORY_OF]->(Category)`
  - `(Product)-[:HAS_MODEL]->(ProductModel)` & `(ProductModel)-[:MANUFACTURED_BY]->(Brand)`
  - `(Product)-[:HAS_FEATURE]->(Feature)` & `(Product)-[:HAS_SPECIFICATION]->(Specification)`
  - `(Product)-[:HAS_CONNECTOR]->(Connector)` & `(Product)-[:SUPPORTS_PROTOCOL]->(Protocol)`
  - `(Product)-[:COMPATIBLE_WITH]->(ProductModel)` & `(Product)-[:INCOMPATIBLE_WITH]->(ProductModel)`
  - `(Product)-[:HAS_PART_NUMBER]->(PartNumber)` & `(Product)-[:REPLACES]->(PartNumber)`
  - `(Product)-[:SIMILAR_TO]->(Product)` (only when same category AND shared part number)
  - `(Product)-[:HAS_WARRANTY]->(Warranty)`
  - `(Product)-[:HAS_ISSUE]->(Issue)` & `(Issue)-[:RESOLVED_BY]->(Solution)`
  - `(Review)-[:REVIEWS]->(Product)`, `(Review)-[:REPORTS]->(Issue)`, `(Review)-[:SUGGESTS]->(Solution)`

## 8. Offline Knowledge Processing Workflow
1. `npm run preprocess` -> streams raw JSONL into `server/data/processed/{products,documents,relationships,entities,manifest}.json`.
2. `npm run index` -> computes 384-dim `all-MiniLM-L6-v2` embeddings in batches and persists `server/data/processed/embeddings.json`.
3. `npm run seed` -> creates Neo4j constraints/indexes and merges nodes/relationships in batches (`UNWIND`, default batch size `200`).
4. `npm run benchmark:gen` -> generates 100 verifiable questions (`20` per intent) in `server/data/processed/benchmarkQuestions.json`.

The Express server loads persisted indexes at startup and never rebuilds the KG or recomputes all embeddings per request.

## 9. Online Customer Query Processing Workflow
1. `POST /api/ask` receives `{ question, method }`.
2. `queryUnderstanding.js` extracts entities and classifies intent.
3. `retrieval.js` executes KG subgraph retrieval and hybrid document retrieval concurrently via `Promise.all`.
4. `synthesis.js` linearizes KG facts, formats document passages with ASIN/source metadata, and calls `llm.js`.
5. The response returns `{ answer, entities, entityDetails, intent, facts, documents, subgraph, kgSource, timeMs, method }`.

## 10. Entity Recognition & Intent Classification
- **Entity Recognition (`extractEntitiesDetailed`):** Prioritizes exact/normalized matching for `parent_asin`, `PartNumber`, and `ApplianceModel`, followed by normalized `Brand`, `Product` (exact/substring/token-overlap), and `Issue` matching.
- **Intent Classification (`classifyIntent`):** Deterministic rule-based classifier mapping queries into the 5 paper categories: `compatibility`, `troubleshooting`, `feature`, `warranty`, and `general`.

## 11. BM25 Sparse & Dense Semantic Retrieval
- **Sparse (`retrieveSparse`):** MiniSearch BM25 over `text`, `product`, `brand`, `category`, `parent_asin`, preserving alphanumeric part/model tokens.
- **Dense (`retrieveDense`):** Cosine similarity between the query embedding and precomputed `Xenova/all-MiniLM-L6-v2` embeddings (supports `local`, `gemini`, `openai`, or `tfidf_demo` fallback).

## 12. Knowledge Graph Retrieval & Two-Hop Traversal
- `retrieveSubgraph()` queries Neo4j using `apoc.path.subgraphAll` with an automatic `OPTIONAL MATCH` 2-hop Cypher fallback for Aura instances without APOC, plus an automatic local processed-KG fallback when Neo4j is unreachable.
- Applies intent-aware relationship prioritization, deduplicates nodes/links/triples, enforces `KG_MAX_NODES` (`35`) and `KG_MAX_FACTS` (`40`), and includes `[ASIN: ...]` provenance on facts.

## 13. Hybrid Retrieval & Graph-Enhanced Answer Synthesis
- `retrieveHybrid()` fuses BM25 and Dense scores using configurable weighted sum (`0.5 * sparse + 0.5 * dense`) or Reciprocal Rank Fusion (`HYBRID_FUSION=rrf`).
- `processQuestion(..., 'ours')` enforces KG facts as ground truth, distinguishes seller descriptions/reviews from verified specs, and refuses to hallucinate when neither KG facts nor relevant documents match.

## 14. Five Benchmark Methods
1. `llm_only`: `Query -> LLM -> Answer` (no retrieval).
2. `standard_rag`: `Query -> Dense Semantic Retrieval (Top-4) -> LLM -> Answer`.
3. `kg_only`: `Query -> Entity Extraction -> 2-Hop KG Subgraph -> LLM -> Answer`.
4. `hybrid`: `Query -> BM25 + Dense Hybrid Retrieval (Top-4) -> LLM -> Answer` (no KG).
5. `ours`: `Query -> 2-Hop KG Subgraph + Hybrid Retrieval (Top-4) -> Context Fusion -> LLM -> Answer`.

## 15. Evaluation Metrics & Results
`server/evaluate.js` evaluates all 5 methods on identical questions using:
- **Generation metrics:** Factual Accuracy (%), BLEU-4, ROUGE-L, Average Response Time (ms).
- **Retrieval metrics (for `standard_rag`, `hybrid`, `ours`):** `Precision@4`, `Recall@4`, `MRR`.
- Results are persisted to `server/data/evalResults.json` along with `evaluationMode` (`llm` vs `fallback_rule_based`).

## 16. Repository Structure
- `server/config.js` — Centralized env config, path resolution, validation
- `server/preprocess.js` — Streaming JSONL preprocessor & rule-based KG extractor
- `server/indexEmbeddings.js` — Offline Sentence Transformer embedding builder
- `server/neo4j.js` & `server/seed.js` — Neo4j driver, health checks, batched KG seeding
- `server/queryUnderstanding.js` — Entity linking & 5-class intent classifier
- `server/retrieval.js` — 2-hop KG traversal + Sparse/Dense/Hybrid retrieval
- `server/synthesis.js` & `server/llm.js` — 5-method QA pipeline & LLM/embedding providers
- `server/generateBenchmark.js` & `server/evaluate.js` — 100-question benchmark generator & evaluator
- `server/tests/pipeline.test.js` — Automated Node tests
- `client/src/` — React + Vite UI (`App.jsx`, `ChatBox.jsx`, `ResultPanel.jsx`, `App.css`)

## 17. Environment Configuration & Execution Commands
1. Copy `.env.example` to `.env` (or `server/.env`) and set `NEO4J_*` and `GEMINI_API_KEY` / `OPENAI_API_KEY`.
2. Install dependencies:
   ```bash
   npm install
   npm --prefix client install
   ```
3. Run offline pipeline:
   ```bash
   npm run preprocess
   npm run index
   npm run seed
   npm run benchmark:gen
   ```
4. Run app & tests:
   ```bash
   npm test
   npm run server
   npm run client
   npm run evaluate
   ```

## 18. End-to-End Example Workflow
- **Query:** *"Does WD12X10327 Rack Roller and stud assembly Kit replace part AP4980629?"*
- **Entity Extraction:** `WD12X10327` (`PartNumber`), `AP4980629` (`PartNumber`), `B07W42P978` (`Product`)
- **Intent:** `compatibility`
- **KG Retrieval:** `(Product {parent_asin: "B07W42P978"})-[:REPLACES]->(PartNumber {name: "AP4980629"})`
- **Hybrid Doc Retrieval:** Retrieves `B07W42P978_meta` and `B07W42P978_desc` listing replaced parts.
- **Synthesis:** Confirms `WD12X10327` (`B07W42P978`) replaces `AP4980629` with ASIN citation.

## 19. Differences From the Research Paper
- Uses the public **Amazon Appliances 2023** metadata dataset instead of the paper's private proprietary dataset.
- Uses rule-based entity/relationship extraction with provenance instead of bulk LLM extraction to avoid excessive API cost.
- Uses `Xenova/all-MiniLM-L6-v2` local embeddings + MiniSearch BM25 instead of a separate external vector database service.
- Graph-embedding similarity retrieval (`TransE`/graph embeddings) is not implemented; graph retrieval relies on exact/normalized entity linking + 2-hop intent-aware Cypher traversal.

## 20. Current Limitations & Future Enhancements
- Customer review nodes/passages are only populated if a local Amazon Appliances reviews JSONL file is provided via `REVIEWS_PATH`.
- Graph-embedding similarity for unseen entity linking is not yet implemented.
- Benchmark questions in `benchmarkQuestions.json` are auto-generated with `validated: false` and benefit from manual spot-checking.


---

## 21. Personalized E-Commerce Extension (`graph-rag`)

### Objective & Architecture
`graph-rag` extends the research paper's future-work direction by combining **MongoDB** (transactional customer auth, cart, and simulated orders) with **Neo4j + Hybrid Retrieval** to deliver purchase-history-aware product search, dynamic recommendations, and a floating **Ask Graph AI** shopping assistant.

```mermaid
flowchart LR
    UI["React Storefront & Floating Ask Graph AI"] --> API["Express API + JWT Auth"]
    API --> MONGO["MongoDB (Users, Cart, Simulated Orders)"]
    API --> CAT["Processed Product Catalog + Reviews (2,000 products)"]
    API --> NEO["Neo4j Knowledge Graph (Compatibility & Parts)"]
    MONGO --> PERS["Personalized Ranking & Chatbot Context"]
    CAT --> PERS
    NEO --> PERS
```

### MongoDB & Neo4j Responsibilities
- **MongoDB (Mongoose):** Stores only customer-specific transactional data (`User`, `Cart`, `Order`). Every `Order` item records `parent_asin`, `name`, `quantity`, `priceAtPurchase`, `brand`, `modelOrPart`, and `image` (`isSimulated: true`, `currency: 'USD'`).
- **Neo4j + Processed Catalog:** Remains the single source of truth for product metadata, specifications, compatibility relationships, and customer reviews—linked via `parent_asin`.

### Personalized Ranking Formula (`server/personalization.js`)
For authenticated customers with purchase history:
```text
Final Score = 0.55 * QueryRelevance + 0.25 * GraphCompatibility + 0.10 * PurchaseHistoryRelevance + 0.05 * BrandPreference + 0.05 * ProductQuality
```
Explicit `INCOMPATIBLE_WITH` matches are penalized (`-0.8`) and tagged `incompatible`, while unknown compatibility remains `unknown`. Customers with no order history receive standard non-personalized ranking.

### Environment Variables & Commands
Add to `.env` or `server/.env`:
```env
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net
JWT_SECRET=<strong-random-secret>
```
Run `npm run evaluate:personalization` to compare non-personalized hybrid search, non-personalized Graph-RAG, and personalized Graph-RAG (`Precision@5`, `Recall@5`, `MRR`, `NDCG@5`, `CompatibilityRate@5`).


---

## 22. Graph RAG Retrieval-Only Accuracy Evaluation (1,000 Questions, Zero LLM Calls)

### Purpose & Distinction From Answer-Generation Evaluation
`server/retrievalEval.js` evaluates **only** the proposed Graph-Enhanced RAG retrieval pipeline (`extractEntities` -> `classifyIntent` -> `parallelRetrieve(KG + Hybrid Docs)`), without calling Gemini or OpenAI (`llmApiCalls = 0`).
- **Graph RAG Retrieval Accuracy** measures whether all required ground-truth facts (`expectedAsins`, `requiredFacts`, units, polarity) are present in the retrieved KG subgraph + top-4 hybrid documents.
- This is a **retrieval completeness** metric and must **not** be directly compared against the research paper's 91% final LLM answer-generation accuracy.

### Ground-Truth Benchmark (`server/data/processed/retrievalBenchmark.json`)
Generated deterministically from raw `dataset/meta_Electronics.jsonl` and `dataset/Electronics.jsonl` (`npm run retrieval:gen`) without using any LLM or querying Neo4j:
- **Compatibility & Incompatibility** (`300` questions)
- **Technical Specifications & Features** (`300` questions, with normalized values & units)
- **Warranty Information** (`100` questions, with duration equivalence such as `12 months` = `1 year`)
- **General Product Information** (`297` questions, multi-fact Brand + Category)
- **Troubleshooting** (`3` questions from reviews with explicit issue + resolution evidence)

### Metrics & Commands
- **Query-level Retrieval Accuracy (%):** `(Successfully retrieved queries / Total evaluated queries) × 100`
- **Required-Fact Recall:** `Correctly retrieved required facts / Total required facts`
- **Component Diagnostics:** `KG Only Accuracy` vs `Hybrid Docs Only Accuracy` vs `Combined Graph RAG Accuracy`
- **Commands:**
  ```bash
  npm run retrieval:gen       # Generate 1,000-question benchmark
  npm run evaluate:retrieval  # Run retrieval-only evaluation (0 LLM tokens)
  ```


---

## 23. Upgraded Query Understanding: spaCy NER & Fine-Tuned BERT

### Architecture Overview
To align query understanding with the research paper without paid LLM API calls, the Node.js backend delegates query analysis to a local Python FastAPI microservice (`nlp_service/app.py` on `http://127.0.0.1:8000`):
1. **spaCy NER + EntityRuler (`nlp_service/train_spacy_ner.py`):** Starts from `en_core_web_sm`, fine-tunes the NER component on `1,400` Electronics examples across `9` entity types (`PRODUCT`, `BRAND`, `PRODUCT_MODEL`, `PART_NUMBER`, `FEATURE`, `SPECIFICATION`, `CONNECTOR`, `PROTOCOL`, `ISSUE`), and integrates an `EntityRuler` built from `662` catalog patterns. `server/queryUnderstanding.js` links extracted entities back to Neo4j/catalog nodes (`linkSpacyEntityToCache`).
2. **Fine-Tuned BERT Intent Classifier (`nlp_service/train_bert_intent.py`):** Fine-tunes `bert-base-uncased` with a 5-class sequence classification head (`compatibility`, `troubleshooting`, `feature`, `warranty`, `general`) using `2,000` training, `250` validation, and `250` held-out test examples (disjoint entity pools and zero overlap with `retrievalBenchmark.json`), returning softmax confidence scores.
3. **Graceful Fallback:** If the Python NLP service is offline, `analyzeQuery()` automatically falls back to deterministic exact/token entity matching and keyword intent rules (`nlpSource: 'rule_fallback'`).

### Windows Setup, Training & Startup Commands
```powershell
# 1. Create Python virtual environment & install dependencies
python -m venv nlp_service/.venv
.\nlp_service\.venv\Scripts\pip.exe install -r nlp_service/requirements.txt
.\nlp_service\.venv\Scripts\python.exe -m spacy download en_core_web_sm

# 2. Prepare training data & train both models locally
npm run nlp:prepare
npm run nlp:train:ner
npm run nlp:train:bert

# 3. Start the FastAPI NLP service (Terminal 1)
npm run nlp:serve

# 4. Start Node.js backend & React frontend (Terminals 2 & 3)
npm run server
npm run client
```

### Measured NLP Evaluation Results (Held-Out Sets, 0 LLM Tokens)
- **spaCy NER + EntityRuler (`250` held-out samples, disjoint entity pools):**
  - Precision: `0.9449` (`94.49%`) | Recall: `0.9434` (`94.34%`) | F1-score: `0.9441` (`94.41%`)
- **Fine-Tuned `bert-base-uncased` Intent Classifier (`250` held-out samples, `50` per class):**
  - Accuracy: `1.0000` (`100%`) | Precision: `1.0000` | Recall: `1.0000` | Macro F1: `1.0000`
  - *(Note: Synthetic template-generated held-out queries with disjoint entity pools; real-world noisy/unseen phrasing may score lower.)*
