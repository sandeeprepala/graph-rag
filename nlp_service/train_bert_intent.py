import argparse
import json
from pathlib import Path
import numpy as np
import torch
from torch.utils.data import Dataset, DataLoader
from transformers import AutoTokenizer, AutoModelForSequenceClassification
from sklearn.metrics import accuracy_score, precision_recall_fscore_support, confusion_matrix

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
MODEL_DIR = BASE_DIR / "models" / "bert_intent_classifier"

INTENTS = ["compatibility", "troubleshooting", "feature", "warranty", "general"]
LABEL2ID = {lbl: idx for idx, lbl in enumerate(INTENTS)}
ID2LABEL = {idx: lbl for idx, lbl in enumerate(INTENTS)}


class IntentDataset(Dataset):
    def __init__(self, rows, tokenizer, max_len=64):
        self.texts = [r["text"] for r in rows]
        self.labels = [LABEL2ID[r["label"]] for r in rows]
        self.enc = tokenizer(
            self.texts,
            truncation=True,
            padding="max_length",
            max_length=max_len,
            return_tensors="pt",
        )

    def __len__(self):
        return len(self.labels)

    def __getitem__(self, idx):
        return {
            "input_ids": self.enc["input_ids"][idx],
            "attention_mask": self.enc["attention_mask"][idx],
            "labels": torch.tensor(self.labels[idx], dtype=torch.long),
        }


def evaluate_model(model, loader, device):
    model.eval()
    preds, golds = [], []
    with torch.no_grad():
        for batch in loader:
            input_ids = batch["input_ids"].to(device)
            attention_mask = batch["attention_mask"].to(device)
            out = model(input_ids=input_ids, attention_mask=attention_mask)
            pred = torch.argmax(out.logits, dim=-1).cpu().numpy()
            preds.extend(pred.tolist())
            golds.extend(batch["labels"].numpy().tolist())

    acc = accuracy_score(golds, preds)
    prec, rec, f1, _ = precision_recall_fscore_support(golds, preds, average="macro", zero_division=0)
    cm = confusion_matrix(golds, preds, labels=list(range(len(INTENTS)))).tolist()
    return {
        "samples": len(golds),
        "accuracy": round(float(acc), 4),
        "precision": round(float(prec), 4),
        "recall": round(float(rec), 4),
        "macroF1": round(float(f1), 4),
        "labels": INTENTS,
        "confusionMatrix": cm,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--lr", type=float, default=2e-5)
    args = parser.parse_args()

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[bert] Training on device: {device} | epochs={args.epochs}, batch_size={args.batch_size}")

    train_rows = json.loads((DATA_DIR / "train_intent.json").read_text(encoding="utf-8"))
    val_rows = json.loads((DATA_DIR / "val_intent.json").read_text(encoding="utf-8"))
    test_rows = json.loads((DATA_DIR / "test_intent.json").read_text(encoding="utf-8"))

    model_name = "bert-base-uncased"
    tokenizer = AutoTokenizer.from_pretrained(model_name)
    model = AutoModelForSequenceClassification.from_pretrained(
        model_name,
        num_labels=len(INTENTS),
        id2label=ID2LABEL,
        label2id=LABEL2ID,
    ).to(device)

    train_loader = DataLoader(IntentDataset(train_rows, tokenizer), batch_size=args.batch_size, shuffle=True)
    val_loader = DataLoader(IntentDataset(val_rows, tokenizer), batch_size=args.batch_size)
    test_loader = DataLoader(IntentDataset(test_rows, tokenizer), batch_size=args.batch_size)

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)

    for epoch in range(args.epochs):
        model.train()
        total_loss = 0.0
        for batch in train_loader:
            optimizer.zero_grad()
            input_ids = batch["input_ids"].to(device)
            attention_mask = batch["attention_mask"].to(device)
            labels = batch["labels"].to(device)
            out = model(input_ids=input_ids, attention_mask=attention_mask, labels=labels)
            out.loss.backward()
            optimizer.step()
            total_loss += out.loss.item()

        val_metrics = evaluate_model(model, val_loader, device)
        print(
            f"[bert] Epoch {epoch + 1}/{args.epochs} | Loss: {total_loss / len(train_loader):.4f} | "
            f"Val Acc: {val_metrics['accuracy']} | Val Macro-F1: {val_metrics['macroF1']}"
        )

    test_metrics = evaluate_model(model, test_loader, device)
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(MODEL_DIR)
    tokenizer.save_pretrained(MODEL_DIR)
    (DATA_DIR / "bert_eval.json").write_text(json.dumps(test_metrics, indent=2), encoding="utf-8")

    print("[bert] Saved fine-tuned model to", MODEL_DIR)
    print("[bert] Held-out Test Evaluation:", json.dumps(test_metrics, indent=2))


if __name__ == "__main__":
    main()
