Amazon Reviews 2023 — Electronics filtered research subset
Source: https://huggingface.co/datasets/McAuley-Lab/Amazon-Reviews-2023

{
  "source": "https://huggingface.co/datasets/McAuley-Lab/Amazon-Reviews-2023",
  "category": "Electronics",
  "sampling": "Initial 64 MiB metadata and 128 MiB review streams; targeted quality and shared model-token selection; not representative random sample. Candidate pairs require manual validation.",
  "metadata_records_scanned": 18329,
  "review_records_scanned": 215621,
  "selected_products": 3000,
  "products_with_retained_reviews": 2120,
  "review_count": 5092,
  "max_reviews_per_product": 10,
  "candidate_pair_count": 17
}

Both JSONL files retain original source fields. Matching key: parent_asin. Reviews are customer reports, not verified support tickets. Candidate pairs in manifest are heuristic discovery hints, not verified compatibility facts. Validate compatibility before use. This subset uses bounded source prefixes and is not representative of all Electronics.

Extract ZIP in project root into electronics_subset/. Set DATASET_PATH=./electronics_subset/meta_Electronics.jsonl and REVIEWS_PATH=./electronics_subset/Electronics.jsonl; MAX_PRODUCTS=3000; MAX_REVIEWS_PER_PRODUCT=10.
