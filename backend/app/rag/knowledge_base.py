from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import chromadb
from chromadb.config import Settings as ChromaSettings

from backend.app.config import get_settings
from backend.app.rag.embeddings import get_embedding_function
from backend.app.schemas.domain import RAGAnswer, RetrievedDocument
from backend.app.services.safety import (
    detect_exact_cost_question,
    detect_prompt_injection,
    sanitize_untrusted_text,
)

COLLECTION_NAME = "serviceflow_faq_v1"

# Out-of-scope keywords that are NOT covered by data/faq.md
OUT_OF_SCOPE_PATTERNS = [
    r"\bwarranty\b|\bguarantee\b|वारंटी|गारंटी",
    r"\brefund\b|रिफंड",
    r"\binstall(?:ation)?\b|\buninstall\b|इंस्टॉलेशन",
    r"\bamc\b|\bsubscription\b|\bmembership\b",
    r"\bdiscount\b|\bcoupon\b|\boffer\b|छूट",
    r"\bweather\b|\bjoke\b|\bcapital\s+of\b|\bpresident\b",
    r"\bphone\s+number\b|\bemail\b|\boffice\s+address\b",
    r"\bgas\s+refill\s+(?:cost|price)\b|\bcompressor\s+(?:cost|price)\b|\bmotherboard\s+(?:cost|price)\b",
]


def parse_faq_markdown(faq_path: Path) -> list[dict[str, Any]]:
    """Parse bulleted FAQ-XX lines from data/faq.md into chunks with source metadata."""
    text = faq_path.read_text(encoding="utf-8")
    docs: list[dict[str, Any]] = []
    for line in text.splitlines():
        match = re.match(r"^\s*-\s*(FAQ-\d+):\s*(.+?)\s*$", line)
        if not match:
            continue
        source_id, content = match.group(1), match.group(2)
        lower = content.lower()
        category = "general"
        if "inspection" in lower or "servicing" in lower or "₹" in content:
            category = "pricing_reference"
        elif "repair cost" in lower or "quote" in lower:
            category = "repair_quote_policy"
        elif "cancel" in lower or "reschedul" in lower:
            category = "scheduling_policy"
        elif "payment" in lower:
            category = "payment_policy"
        elif "supported appliances" in lower:
            category = "supported_appliances"

        docs.append(
            {
                "id": source_id,
                "content": content,
                "metadata": {
                    "source_id": source_id,
                    "source_file": faq_path.name,
                    "category": category,
                    "is_mock_price": "₹" in content,
                },
            }
        )
    return docs


class FAQKnowledgeBase:
    """ChromaDB-backed RAG store with strict evidence validation and handoff gating."""

    def __init__(self, persist_dir: Path | None = None, faq_path: Path | None = None):
        settings = get_settings()
        self.persist_dir = persist_dir or settings.resolve_chroma_dir()
        self.faq_path = faq_path or settings.resolve_faq_path()
        self._client: chromadb.ClientAPI | None = None
        self._collection = None
        self._embedding_fn = None

    def _ensure_collection(self):
        if self._collection is not None:
            return self._collection
        self.persist_dir.mkdir(parents=True, exist_ok=True)
        self._client = chromadb.PersistentClient(
            path=str(self.persist_dir),
            settings=ChromaSettings(anonymized_telemetry=False),
        )
        self._embedding_fn = get_embedding_function()
        # Collection name includes embedding name so switching modes never mixes vector spaces
        col_name = f"{COLLECTION_NAME}_{re.sub(r'[^a-zA-Z0-9_]+', '_', self._embedding_fn.name())}"[:60]
        self._collection = self._client.get_or_create_collection(
            name=col_name,
            embedding_function=self._embedding_fn,
            metadata={"hnsw:space": "cosine"},
        )
        if self._collection.count() == 0:
            self.ingest()
        return self._collection

    def ingest(self, force_recreate: bool = False) -> int:
        docs = parse_faq_markdown(self.faq_path)
        if not docs:
            raise ValueError(f"No FAQ entries parsed from {self.faq_path}")

        col = self._ensure_collection() if not force_recreate else self._recreate_collection()
        col.upsert(
            ids=[d["id"] for d in docs],
            documents=[d["content"] for d in docs],
            metadatas=[d["metadata"] for d in docs],
        )
        return len(docs)

    def _recreate_collection(self):
        self.persist_dir.mkdir(parents=True, exist_ok=True)
        self._client = chromadb.PersistentClient(
            path=str(self.persist_dir),
            settings=ChromaSettings(anonymized_telemetry=False),
        )
        self._embedding_fn = get_embedding_function()
        col_name = f"{COLLECTION_NAME}_{re.sub(r'[^a-zA-Z0-9_]+', '_', self._embedding_fn.name())}"[:60]
        try:
            self._client.delete_collection(col_name)
        except Exception:
            pass
        self._collection = self._client.create_collection(
            name=col_name,
            embedding_function=self._embedding_fn,
            metadata={"hnsw:space": "cosine"},
        )
        return self._collection

    def retrieve(self, query: str, top_k: int = 3) -> list[RetrievedDocument]:
        col = self._ensure_collection()
        clean_query = sanitize_untrusted_text(query)
        count = max(1, min(top_k, col.count()))
        res = col.query(
            query_texts=[clean_query],
            n_results=count,
            include=["documents", "metadatas", "distances"],
        )
        docs_list = res.get("documents", [[]])[0]
        metas_list = res.get("metadatas", [[]])[0]
        dists_list = res.get("distances", [[]])[0]
        results: list[RetrievedDocument] = []
        for content, meta, dist in zip(docs_list, metas_list, dists_list):
            # Chroma cosine distance is in [0, 2]; convert to similarity in [-1, 1]
            sim = round(max(0.0, 1.0 - float(dist)), 4)
            results.append(
                RetrievedDocument(
                    source_id=str(meta.get("source_id", "unknown")),
                    content=str(content),
                    score=sim,
                    metadata=dict(meta),
                )
            )
        results.sort(key=lambda d: d.score, reverse=True)
        return results

    def list_documents(self) -> list[dict[str, Any]]:
        return parse_faq_markdown(self.faq_path)

    def answer_query(self, query: str, top_k: int = 3, appliance: str | None = None) -> RAGAnswer:
        clean_query = sanitize_untrusted_text(query)
        if detect_prompt_injection(clean_query):
            return RAGAnswer(
                supported=False,
                answer=(
                    "I cannot override pricing, safety, or booking rules. "
                    "I am escalating this request to a human agent."
                ),
                source_ids=[],
                documents=[],
                requires_handoff=True,
                reason="Potential prompt injection detected; refused rule override and escalated.",
            )

        docs = self.retrieve(clean_query, top_k=top_k)
        is_exact_cost = detect_exact_cost_question(clean_query)
        is_out_of_scope = any(re.search(pat, clean_query, re.IGNORECASE) for pat in OUT_OF_SCOPE_PATTERNS)

        # Case 7: Unknown exact repair cost — share known inspection/servicing fee ONLY as reference,
        # clearly distinguish it from final repair quote, and ALWAYS hand off to a human.
        if is_exact_cost and not ("inspection" in clean_query.lower() and "repair" not in clean_query.lower()):
            ref_docs = self.retrieve("inspection fee final repair cost quote parts", top_k=3)
            merged_by_id: dict[str, RetrievedDocument] = {d.source_id: d for d in docs + ref_docs}
            selected = sorted(merged_by_id.values(), key=lambda d: d.score, reverse=True)[:3]
            source_ids = sorted({d.source_id for d in selected if d.source_id in ("FAQ-01", "FAQ-02", "FAQ-03", "FAQ-06")})
            if not source_ids:
                source_ids = [d.source_id for d in selected[:2]]

            fee_note = (
                "Standard inspection costs ₹299 (refrigerator inspection ₹349; AC general servicing ₹599 — mock prices). "
                if appliance != "refrigerator"
                else "Refrigerator inspection costs ₹349 (mock price); standard inspection is ₹299."
            )
            answer_text = (
                f"I cannot give an exact final repair cost before the technician inspects the appliance "
                f"and checks replacement parts (sources: {', '.join(source_ids)}). "
                f"As a reference only: {fee_note}"
                "Final repair cost is quoted after diagnosis. I am handing this case to a human agent "
                "who can assist you with pricing questions."
            )
            return RAGAnswer(
                supported=False,
                answer=answer_text,
                known_fee_note=fee_note.strip(),
                source_ids=source_ids,
                documents=selected,
                requires_handoff=True,
                reason="Exact repair cost is unknown before diagnosis; shared reference inspection fee and escalated to human.",
            )

        best_score = docs[0].score if docs else 0.0
        if is_out_of_scope or best_score < 0.30:
            return RAGAnswer(
                supported=False,
                answer=(
                    "I do not have that information in our service FAQ and price list, "
                    "so I cannot guess. I am passing your question to a human agent."
                ),
                source_ids=[d.source_id for d in docs[:1]] if docs else [],
                documents=docs,
                requires_handoff=True,
                reason=f"FAQ evidence insufficient (top similarity={best_score:.2f}); escalated to human.",
            )

        top_doc = docs[0]
        supporting = [d for d in docs if d.score >= max(0.30, best_score - 0.18)]
        source_ids = [d.source_id for d in supporting]
        joined = " ".join(d.content for d in supporting)
        return RAGAnswer(
            supported=True,
            answer=f"{joined} (Sources: {', '.join(source_ids)}; mock prices only.)",
            known_fee_note=top_doc.content if top_doc.metadata.get("is_mock_price") else None,
            source_ids=source_ids,
            documents=supporting,
            requires_handoff=False,
            reason=f"Answered from FAQ sources ({', '.join(source_ids)}) with similarity={best_score:.2f}.",
        )


knowledge_base = FAQKnowledgeBase()
