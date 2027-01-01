import json
import random
from pathlib import Path
import spacy
from spacy.training import Example

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
MODEL_DIR = BASE_DIR / "models" / "spacy_electronics_ner"

LABELS = [
    "PRODUCT", "BRAND", "PRODUCT_MODEL", "PART_NUMBER",
    "FEATURE", "SPECIFICATION", "CONNECTOR", "PROTOCOL", "ISSUE",
]


def evaluate_ner(nlp, test_data):
    tp = 0
    fp = 0
    fn = 0

    for item in test_data:
        doc = nlp(item["text"])
        pred_spans = {(ent.start_char, ent.end_char, ent.label_) for ent in doc.ents}
        gold_spans = {(s, e, lbl) for s, e, lbl in item["entities"]}

        tp += len(pred_spans & gold_spans)
        fp += len(pred_spans - gold_spans)
        fn += len(gold_spans - pred_spans)

    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0

    return {
        "heldOutSamples": len(test_data),
        "truePositives": tp,
        "falsePositives": fp,
        "falseNegatives": fn,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
    }


def main():
    train_data = json.loads((DATA_DIR / "train_ner.json").read_text(encoding="utf-8"))
    test_data = json.loads((DATA_DIR / "test_ner.json").read_text(encoding="utf-8"))

    nlp = spacy.load("en_core_web_sm")
    if "ner" not in nlp.pipe_names:
        ner = nlp.add_pipe("ner", last=True)
    else:
        ner = nlp.get_pipe("ner")

    for label in LABELS:
        ner.add_label(label)

    # Fine-tune only the NER component
    other_pipes = [p for p in nlp.pipe_names if p != "ner"]
    with nlp.disable_pipes(*other_pipes):
        optimizer = nlp.resume_training()
        epochs = 10
        for epoch in range(epochs):
            random.shuffle(train_data)
            losses = {}
            batches = spacy.util.minibatch(train_data, size=16)
            for batch in batches:
                examples = []
                for item in batch:
                    doc = nlp.make_doc(item["text"])
                    examples.append(Example.from_dict(doc, {"entities": item["entities"]}))
                nlp.update(examples, sgd=optimizer, drop=0.25, losses=losses)
            print(f"[spacy] Epoch {epoch + 1}/{epochs} | NER Loss: {losses.get('ner', 0):.2f}")

    # Integrate EntityRuler after NER fine-tuning (before NER so exact catalog patterns take priority)
    if "entity_ruler" in nlp.pipe_names:
        nlp.remove_pipe("entity_ruler")
    ruler = nlp.add_pipe("entity_ruler", before="ner", config={"overwrite_ents": False})
    patterns = []
    with (DATA_DIR / "entity_patterns.jsonl").open("r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                patterns.append(json.loads(line))
    ruler.add_patterns(patterns)

    metrics = evaluate_ner(nlp, test_data)
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    nlp.to_disk(MODEL_DIR)
    (DATA_DIR / "ner_eval.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")

    print("[spacy] Saved model to", MODEL_DIR)
    print("[spacy] Held-out NER Evaluation:", json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
