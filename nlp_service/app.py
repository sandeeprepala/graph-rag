from pathlib import Path
import torch
import spacy
from fastapi import FastAPI
from pydantic import BaseModel
from transformers import AutoTokenizer, AutoModelForSequenceClassification

BASE_DIR = Path(__file__).resolve().parent
SPACY_DIR = BASE_DIR / "models" / "spacy_electronics_ner"
BERT_DIR = BASE_DIR / "models" / "bert_intent_classifier"

app = FastAPI(title="Graph-RAG Electronics NLP Service", version="1.0.0")

nlp_ner = None
bert_tokenizer = None
bert_model = None
device = torch.device("cuda" if torch.cuda.is_available() else "cpu")


class AnalyzeRequest(BaseModel):
    question: str


@app.on_event("startup")
def load_models():
    global nlp_ner, bert_tokenizer, bert_model
    if SPACY_DIR.exists():
        nlp_ner = spacy.load(SPACY_DIR)
    if BERT_DIR.exists():
        bert_tokenizer = AutoTokenizer.from_pretrained(BERT_DIR)
        bert_model = AutoModelForSequenceClassification.from_pretrained(BERT_DIR).to(device)
        bert_model.eval()


@app.get("/health")
def health():
    return {
        "ok": bool(nlp_ner and bert_model),
        "spacyLoaded": nlp_ner is not None,
        "bertLoaded": bert_model is not None,
        "device": str(device),
    }


@app.post("/analyze")
def analyze(req: AnalyzeRequest):
    text = (req.question or "").strip()
    entities = []
    if nlp_ner and text:
        doc = nlp_ner(text)
        seen = set()
        for ent in doc.ents:
            key = (ent.text.strip().lower(), ent.label_)
            if key not in seen and len(ent.text.strip()) >= 2:
                seen.add(key)
                entities.append({"text": ent.text.strip(), "type": ent.label_})

    intent = "general"
    intent_conf = 0.0
    if bert_model and bert_tokenizer and text:
        enc = bert_tokenizer(text, truncation=True, padding=True, max_length=64, return_tensors="pt").to(device)
        with torch.no_grad():
            logits = bert_model(**enc).logits
            probs = torch.softmax(logits, dim=-1)[0]
            pred_id = int(torch.argmax(probs).item())
            intent = bert_model.config.id2label.get(pred_id, "general")
            intent_conf = round(float(probs[pred_id].item()), 4)

    return {
        "entities": entities,
        "intent": intent,
        "intentConfidence": intent_conf,
    }
