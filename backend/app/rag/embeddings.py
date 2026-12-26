from __future__ import annotations

import hashlib
import math
import re
from typing import Sequence

from chromadb.api.types import Documents, EmbeddingFunction, Embeddings

from backend.app.config import get_settings

# Shared cross-lingual concept buckets (English + Hindi Devanagari + Hinglish)
# Mapped to dedicated dense dimensions so Hindi/Hinglish queries align directly with English FAQ docs.
CROSS_LINGUAL_CONCEPTS: dict[str, tuple[str, ...]] = {
    "inspection": ("inspection", "visit fee", "visiting charge", "standard inspection", "checkup", "इंस्पेक्शन", "जांच", "विजिट", "jaanch"),
    "refrigerator": ("refrigerator", "fridge", "freezer", "फ्रिज", "रेफ्रिजरेटर", "frij"),
    "ac": ("ac", "air conditioner", "cooling", "servicing", "service", "एसी", "एयर कंडीशनर", "सर्विसिंग"),
    "washing_machine": ("washing machine", "washer", "drum", "वॉशिंग मशीन", "वाशिंग मशीन", "kapde"),
    "microwave": ("microwave", "oven", "माइक्रोवेव", "ओवन"),
    "cost": ("cost", "price", "fee", "charge", "quote", "quotation", "amount", "bill", "how much", "rate", "rupee", "₹", "कीमत", "खर्च", "चार्ज", "फीस", "कितना", "बिल", "kitna", "kharcha"),
    "repair": ("repair", "fix", "final", "diagnosis", "मरम्मत", "ठीक", "riper"),
    "parts": ("parts", "replacement", "spare", "component", "पार्ट्स", "पुर्जे", "बदलना"),
    "cancel": ("cancel", "cancellation", "रद्द", "कैंसिल"),
    "reschedule": ("reschedule", "change time", "new time", "availability", "रीशेड्यूल", "समय बदलना", "उपलब्धता"),
    "arrival": ("arrive", "arrives", "window", "delay", "notification", "late", "पहुंच", "देरी", "टाइम"),
    "payment": ("payment", "pay", "after service", "collected", "भुगतान", "पेमेंट", "पैसे"),
    "supported": ("supported", "appliances", "types", "which", "कौन से", "उपलब्ध", "मशीन"),
    "unknown_scope": ("warranty", "guarantee", "refund", "installation", "uninstall", "amc", "subscription", "discount", "coupon", "वारंटी", "गारंटी", "रिफंड", "इंस्टॉलेशन", "छूट"),
}


class LocalMultilingualEmbeddingFunction(EmbeddingFunction[Documents]):
    """
    Lightweight deterministic multilingual embedding function for offline ChromaDB retrieval.

    Combines:
      1. Cross-lingual concept anchor dimensions (en / hi / hi-en aligned).
      2. Hashed word tokens (Unicode-aware, preserves Devanagari).
      3. Hashed character 3-grams for morphological/typo tolerance.
    Output vectors are L2-normalized for cosine similarity.
    """

    def __init__(self, hash_dims: int = 256):
        self.concept_names = list(CROSS_LINGUAL_CONCEPTS.keys())
        self.concept_dims = len(self.concept_names)
        self.hash_dims = hash_dims
        self.total_dims = self.concept_dims + self.hash_dims

    @staticmethod
    def name() -> str:
        return "local-multilingual-hash-v1"

    def get_config(self) -> dict:
        return {"hash_dims": self.hash_dims}

    @staticmethod
    def build_from_config(config: dict) -> LocalMultilingualEmbeddingFunction:
        return LocalMultilingualEmbeddingFunction(hash_dims=int(config.get("hash_dims", 256)))

    def _hash_bucket(self, token: str) -> tuple[int, float]:
        digest = hashlib.blake2b(token.encode("utf-8"), digest_size=8).digest()
        val = int.from_bytes(digest, "little")
        idx = val % self.hash_dims
        sign = 1.0 if ((val >> 8) & 1) == 0 else -1.0
        return idx, sign

    def _embed_one(self, text: str) -> list[float]:
        norm = (text or "").lower().strip()
        vec = [0.0] * self.total_dims

        # 1. Cross-lingual semantic anchor features (weighted stronger)
        for i, cname in enumerate(self.concept_names):
            phrases = CROSS_LINGUAL_CONCEPTS[cname]
            hits = sum(1 for p in phrases if p in norm)
            if hits:
                vec[i] = min(3.0, 1.8 + 0.4 * (hits - 1))

        # 2. Unicode word tokens
        tokens = re.findall(r"[\w\u0900-\u097F]+", norm)
        for tok in tokens:
            idx, sign = self._hash_bucket(f"w:{tok}")
            vec[self.concept_dims + idx] += 0.9 * sign

        # 3. Character 3-grams for fuzzy matching across transliterations
        compact = re.sub(r"\s+", " ", norm)
        for k in range(max(0, len(compact) - 2)):
            tri = compact[k : k + 3]
            if tri.strip():
                idx, sign = self._hash_bucket(f"c:{tri}")
                vec[self.concept_dims + idx] += 0.15 * sign

        # L2 normalize
        mag = math.sqrt(sum(x * x for x in vec))
        if mag > 0:
            vec = [x / mag for x in vec]
        return vec

    def __call__(self, input: Documents) -> Embeddings:
        return [self._embed_one(doc) for doc in input]


class GeminiEmbeddingAdapter(EmbeddingFunction[Documents]):
    """Uses Google Gemini text-embedding-004 (multilingual) via langchain-google-genai."""

    def __init__(self, api_key: str, model: str = "models/text-embedding-004"):
        from langchain_google_genai import GoogleGenerativeAIEmbeddings

        self._client = GoogleGenerativeAIEmbeddings(model=model, google_api_key=api_key)

    @staticmethod
    def name() -> str:
        return "gemini-text-embedding-004"

    def __call__(self, input: Documents) -> Embeddings:
        return self._client.embed_documents(list(input))


def get_embedding_function() -> EmbeddingFunction[Documents]:
    settings = get_settings()
    if settings.embedding_mode == "gemini" and settings.google_api_key.strip():
        return GeminiEmbeddingAdapter(api_key=settings.google_api_key.strip())
    if settings.embedding_mode == "sentence-transformers":
        try:
            from chromadb.utils import embedding_functions

            return embedding_functions.SentenceTransformerEmbeddingFunction(
                model_name="paraphrase-multilingual-MiniLM-L12-v2"
            )
        except Exception:
            # Graceful fallback when optional torch/sentence-transformers isn't installed
            return LocalMultilingualEmbeddingFunction()
    if settings.embedding_mode == "chromadb-default":
        from chromadb.utils import embedding_functions

        return embedding_functions.DefaultEmbeddingFunction()
    return LocalMultilingualEmbeddingFunction()
