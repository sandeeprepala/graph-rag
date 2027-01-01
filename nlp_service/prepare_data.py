import json
import os
import random
import re
from pathlib import Path

random.seed(42)

REPO_ROOT = Path(__file__).resolve().parent.parent
PROCESSED_DIR = REPO_ROOT / "server" / "data" / "processed"
OUT_DIR = Path(__file__).resolve().parent / "data"
OUT_DIR.mkdir(parents=True, exist_ok=True)

PRODUCT_NOUNS = [
    "charger", "laptop", "cable", "adapter", "battery", "headphones", "earbuds",
    "router", "monitor", "speaker", "camera", "smartwatch", "tablet", "keyboard",
    "mouse", "remote", "ssd", "hard drive", "hub", "power bank", "screen protector",
    "case", "watch band", "sd card", "webcam", "microphone",
]

SPEC_SAMPLES = [
    "65W", "45W", "100W", "19.5V", "12V", "5V", "3.34A", "5000mAh", "47Wh",
    "16GB", "256GB", "1TB", "14-inch", "15.6-inch", "4K", "1080p", "10Gbps",
]

ISSUE_SAMPLES = [
    "disconnecting", "not charging", "overheating", "flickering", "static noise",
    "not pairing", "won't turn on", "slow transfer", "loose connection", "battery drain",
]

FEATURE_SAMPLES = [
    "fast charging", "noise cancellation", "waterproof", "foldable design",
    "backlit keys", "surge protection", "braided nylon", "wireless charging",
]


def load_electronics_vocab():
    products = json.loads((PROCESSED_DIR / "products.json").read_text(encoding="utf-8"))
    entities = json.loads((PROCESSED_DIR / "entities.json").read_text(encoding="utf-8"))
    bench_path = PROCESSED_DIR / "retrievalBenchmark.json"
    bench_questions = set()
    if bench_path.exists():
        bench = json.loads(bench_path.read_text(encoding="utf-8"))
        bench_questions = {q["question"].strip().lower() for q in bench.get("questions", [])}

    brands = [b for b in entities.get("brands", []) if 2 <= len(b) <= 24][:180]
    models = [m for m in entities.get("models", []) if 4 <= len(m) <= 28 and not m.isdigit()][:220]
    parts = [p for p in entities.get("parts", []) if 5 <= len(p) <= 18][:180]
    connectors = entities.get("connectors", []) or ["USB-C", "USB-A", "HDMI", "DisplayPort", "Lightning", "Micro-USB", "3.5mm Audio"]
    protocols = entities.get("protocols", []) or ["Bluetooth", "Wi-Fi", "USB-PD", "Quick Charge", "Thunderbolt", "Qi Wireless"]

    return {
        "products": products,
        "brands": brands,
        "models": models,
        "parts": parts,
        "connectors": connectors,
        "protocols": protocols,
        "bench_questions": bench_questions,
    }


def build_ner_example(text, span_defs):
    """
    Finds non-overlapping character spans for (substring, label) pairs.
    """
    entities = []
    occupied = []
    for substr, label in span_defs:
        if not substr or len(substr.strip()) < 2:
            continue
        pattern = re.escape(substr.strip())
        for m in re.finditer(pattern, text):
            s, e = m.start(), m.end()
            if any(not (e <= os_ or s >= oe_) for os_, oe_ in occupied):
                continue
            occupied.append((s, e))
            entities.append([s, e, label])
            break
    return {"text": text, "entities": sorted(entities, key=lambda x: x[0])}


def generate_intent_and_ner_datasets(vocab):
    brands = vocab["brands"]
    models = vocab["models"]
    parts = vocab["parts"]
    connectors = vocab["connectors"]
    protocols = vocab["protocols"]
    bench_q = vocab["bench_questions"]

    # Diverse conversational templates (deliberately distinct from retrievalBenchmark templates)
    compat_templates = [
        ("Will this {spec} {prod} work with my {brand} {model}?", [("spec", "SPECIFICATION"), ("prod", "PRODUCT"), ("brand", "BRAND"), ("model", "PRODUCT_MODEL")]),
        ("Can I use {part} on a {brand} {model}?", [("part", "PART_NUMBER"), ("brand", "BRAND"), ("model", "PRODUCT_MODEL")]),
        ("Looking for a {conn} {prod} that fits {model}", [("conn", "CONNECTOR"), ("prod", "PRODUCT"), ("model", "PRODUCT_MODEL")]),
        ("Does {brand} {prod} support {model}?", [("brand", "BRAND"), ("prod", "PRODUCT"), ("model", "PRODUCT_MODEL")]),
        ("Is {part} a direct replacement for {model}?", [("part", "PART_NUMBER"), ("model", "PRODUCT_MODEL")]),
        ("Need a compatible {prod} for {brand} {model}", [("prod", "PRODUCT"), ("brand", "BRAND"), ("model", "PRODUCT_MODEL")]),
        ("Do these {conn} {prod}s pair with {model}?", [("conn", "CONNECTOR"), ("prod", "PRODUCT"), ("model", "PRODUCT_MODEL")]),
        ("Can {brand} {part} fit my {prod}?", [("brand", "BRAND"), ("part", "PART_NUMBER"), ("prod", "PRODUCT")]),
    ]

    troubleshoot_templates = [
        ("Why is my {brand} {prod} {issue}?", [("brand", "BRAND"), ("prod", "PRODUCT"), ("issue", "ISSUE")]),
        ("How do I stop {proto} {prod} from {issue}?", [("proto", "PROTOCOL"), ("prod", "PRODUCT"), ("issue", "ISSUE")]),
        ("My {model} keeps {issue}, any fix?", [("model", "PRODUCT_MODEL"), ("issue", "ISSUE")]),
        ("Customers say {brand} {prod} is {issue} after a week", [("brand", "BRAND"), ("prod", "PRODUCT"), ("issue", "ISSUE")]),
        ("{prod} {part} {issue} on {proto}, how to troubleshoot?", [("prod", "PRODUCT"), ("part", "PART_NUMBER"), ("issue", "ISSUE"), ("proto", "PROTOCOL")]),
        ("Help! {brand} {model} {issue} when using {conn}", [("brand", "BRAND"), ("model", "PRODUCT_MODEL"), ("issue", "ISSUE"), ("conn", "CONNECTOR")]),
        ("Are there known issues with {brand} {prod} {issue}?", [("brand", "BRAND"), ("prod", "PRODUCT"), ("issue", "ISSUE")]),
        ("Fix {issue} on {model} {prod}", [("issue", "ISSUE"), ("model", "PRODUCT_MODEL"), ("prod", "PRODUCT")]),
    ]

    feature_templates = [
        ("Does this {brand} {prod} have a {conn} port?", [("brand", "BRAND"), ("prod", "PRODUCT"), ("conn", "CONNECTOR")]),
        ("What is the output power of {brand} {part} ({spec})?", [("brand", "BRAND"), ("part", "PART_NUMBER"), ("spec", "SPECIFICATION")]),
        ("Does {model} support {proto} and {feat}?", [("model", "PRODUCT_MODEL"), ("proto", "PROTOCOL"), ("feat", "FEATURE")]),
        ("Tell me the {spec} specs and {conn} connectivity on {brand} {prod}", [("spec", "SPECIFICATION"), ("conn", "CONNECTOR"), ("brand", "BRAND"), ("prod", "PRODUCT")]),
        ("Can {brand} {prod} deliver {spec} via {proto}?", [("brand", "BRAND"), ("prod", "PRODUCT"), ("spec", "SPECIFICATION"), ("proto", "PROTOCOL")]),
        ("Does {part} include {feat}?", [("part", "PART_NUMBER"), ("feat", "FEATURE")]),
        ("How fast does this {conn} {prod} transfer data?", [("conn", "CONNECTOR"), ("prod", "PRODUCT")]),
        ("What {proto} version does {brand} {model} use?", [("proto", "PROTOCOL"), ("brand", "BRAND"), ("model", "PRODUCT_MODEL")]),
    ]

    warranty_templates = [
        ("How long is the warranty on {brand} {prod}?", [("brand", "BRAND"), ("prod", "PRODUCT")]),
        ("Does {brand} {model} include manufacturer warranty coverage?", [("brand", "BRAND"), ("model", "PRODUCT_MODEL")]),
        ("What is the return and guarantee policy for {part}?", [("part", "PART_NUMBER")]),
        ("Are defects covered under warranty for this {brand} {prod}?", [("brand", "BRAND"), ("prod", "PRODUCT")]),
        ("Warranty duration for {model} {prod}", [("model", "PRODUCT_MODEL"), ("prod", "PRODUCT")]),
        ("Can I get a warranty replacement for my {brand} {prod}?", [("brand", "BRAND"), ("prod", "PRODUCT")]),
        ("Is there a one-year guarantee on {part}?", [("part", "PART_NUMBER")]),
        ("Tell me the warranty terms for {brand} {model}", [("brand", "BRAND"), ("model", "PRODUCT_MODEL")]),
    ]

    general_templates = [
        ("Show me {brand} {prod}s", [("brand", "BRAND"), ("prod", "PRODUCT")]),
        ("Find {proto} {prod}s with {conn}", [("proto", "PROTOCOL"), ("prod", "PRODUCT"), ("conn", "CONNECTOR")]),
        ("Who makes {part} and what is it?", [("part", "PART_NUMBER")]),
        ("Recommend a good {brand} {prod} for daily use", [("brand", "BRAND"), ("prod", "PRODUCT")]),
        ("Tell me about {brand} {model}", [("brand", "BRAND"), ("model", "PRODUCT_MODEL")]),
        ("Best {spec} {conn} {prod}", [("spec", "SPECIFICATION"), ("conn", "CONNECTOR"), ("prod", "PRODUCT")]),
        ("Browse {brand} {prod} options", [("brand", "BRAND"), ("prod", "PRODUCT")]),
        ("Overview of {model} ({part})", [("model", "PRODUCT_MODEL"), ("part", "PART_NUMBER")]),
    ]

    intent_map = {
        "compatibility": compat_templates,
        "troubleshooting": troubleshoot_templates,
        "feature": feature_templates,
        "warranty": warranty_templates,
        "general": general_templates,
    }

    # Partition brands/models/parts into train-only vs test-only pools to ensure zero entity/text leakage!
    random.shuffle(brands)
    random.shuffle(models)
    random.shuffle(parts)

    split_b = int(len(brands) * 0.8)
    split_m = int(len(models) * 0.8)
    split_p = int(len(parts) * 0.8)

    pools = {
        "train": {
            "brands": brands[:split_b],
            "models": models[:split_m],
            "parts": parts[:split_p],
        },
        "test": {
            "brands": brands[split_b:],
            "models": models[split_m:],
            "parts": parts[split_p:],
        },
    }

    def sample_items(pool_name, count_per_intent):
        p = pools[pool_name]
        intent_rows = []
        ner_rows = []
        seen_txt = set(bench_q)

        for intent, templates in intent_map.items():
            generated = 0
            attempts = 0
            while generated < count_per_intent and attempts < count_per_intent * 10:
                attempts += 1
                tmpl, roles = random.choice(templates)
                values = {
                    "brand": random.choice(p["brands"]),
                    "model": random.choice(p["models"]),
                    "part": random.choice(p["parts"]),
                    "prod": random.choice(PRODUCT_NOUNS),
                    "conn": random.choice(connectors),
                    "proto": random.choice(protocols),
                    "spec": random.choice(SPEC_SAMPLES),
                    "issue": random.choice(ISSUE_SAMPLES),
                    "feat": random.choice(FEATURE_SAMPLES),
                }
                text = tmpl.format(**values)
                if text.lower() in seen_txt:
                    continue
                seen_txt.add(text.lower())

                intent_rows.append({"text": text, "label": intent})
                span_defs = [(values[key], label) for key, label in roles]
                ner_ex = build_ner_example(text, span_defs)
                if len(ner_ex["entities"]) > 0:
                    ner_rows.append(ner_ex)
                generated += 1

        random.shuffle(intent_rows)
        random.shuffle(ner_rows)
        return intent_rows, ner_rows

    # 2,250 train+val (450/intent) + 250 held-out test (50/intent) = 2,500 total
    train_val_intent, train_ner = sample_items("train", 450)
    test_intent, test_ner = sample_items("test", 50)

    # Split train_val_intent into 2,000 train + 250 val (stratified)
    train_intent = []
    val_intent = []
    for intent in intent_map.keys():
        subset = [r for r in train_val_intent if r["label"] == intent]
        val_intent.extend(subset[:50])
        train_intent.extend(subset[50:450])

    random.shuffle(train_intent)
    random.shuffle(val_intent)

    (OUT_DIR / "train_intent.json").write_text(json.dumps(train_intent, indent=2), encoding="utf-8")
    (OUT_DIR / "val_intent.json").write_text(json.dumps(val_intent, indent=2), encoding="utf-8")
    (OUT_DIR / "test_intent.json").write_text(json.dumps(test_intent, indent=2), encoding="utf-8")

    (OUT_DIR / "train_ner.json").write_text(json.dumps(train_ner[:1400], indent=2), encoding="utf-8")
    (OUT_DIR / "test_ner.json").write_text(json.dumps(test_ner[:250], indent=2), encoding="utf-8")

    # Build EntityRuler patterns from catalog entities
    patterns = []
    for b in vocab["brands"]:
        if len(b) >= 2:
            patterns.append({"label": "BRAND", "pattern": b})
    for m in vocab["models"][:500]:
        if len(m) >= 4:
            patterns.append({"label": "PRODUCT_MODEL", "pattern": m})
    for pn in vocab["parts"][:500]:
        if len(pn) >= 4:
            patterns.append({"label": "PART_NUMBER", "pattern": pn})
    for c in vocab["connectors"]:
        patterns.append({"label": "CONNECTOR", "pattern": c})
    for pr in vocab["protocols"]:
        patterns.append({"label": "PROTOCOL", "pattern": pr})
    for noun in PRODUCT_NOUNS:
        patterns.append({"label": "PRODUCT", "pattern": noun})
    for sp in SPEC_SAMPLES:
        patterns.append({"label": "SPECIFICATION", "pattern": sp})
    for iss in ISSUE_SAMPLES:
        patterns.append({"label": "ISSUE", "pattern": iss})
    for ft in FEATURE_SAMPLES:
        patterns.append({"label": "FEATURE", "pattern": ft})

    with (OUT_DIR / "entity_patterns.jsonl").open("w", encoding="utf-8") as f:
        for p in patterns:
            f.write(json.dumps(p) + "\n")

    print(
        f"[prepare_data] Intent: train={len(train_intent)}, val={len(val_intent)}, test={len(test_intent)} | "
        f"NER: train={min(len(train_ner), 1400)}, test={min(len(test_ner), 250)} | "
        f"EntityRuler patterns={len(patterns)}"
    )


if __name__ == "__main__":
    vocab = load_electronics_vocab()
    generate_intent_and_ner_datasets(vocab)
