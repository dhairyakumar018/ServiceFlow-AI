# Technical architecture

```mermaid
flowchart TD
 A[Text simulator / FastAPI] --> B[Calling agent]
 B --> C{Response validation}
 C -->|Confirm or reschedule| D[Detail agent]
 C -->|Cancel| F[Decision agent]
 C -->|Invalid or no answer| R[Bounded retry or pending]
 C -->|Opt out| O[Persist consent and stop]
 D --> E{Details and safety validation}
 E -->|FAQ| K[LangChain RAG / ChromaDB]
 K -->|Supported| D
 K -->|Unknown| H[Human handoff]
 E -->|Ambiguous| D
 E -->|Urgent or unresolved| H
 E -->|Valid| F
 F --> P[Transactional PostgreSQL schedule]
 F -->|Unresolved| H
 P --> M[MongoDB logs via reliable sync]
 H --> M
 R --> M
 O --> M
```
LangSmith traces graph nodes, model calls, retrieval and failures. Every path persists call responses and audit evidence, including early exits. Bound loops and do not repeat customer contact after opt-out.

## Shared state and structured output
State: run_id, thread_id, customer_id, visit_id, messages, call_response, retry_count, clarification_count, extracted_details, retrieved_documents, decision, human_handoff, handoff_reason, do_not_call, errors, status. Use Pydantic models and enums. Details: language (en/hi/hi-en), intent (confirm/cancel/reschedule/question/opt_out/unknown), appliance, problem, landmark, preferred_slot (start/end/flexible), availability (available/unavailable/unknown), urgency (normal/critical), requires_clarification, do_not_call, human_handoff. Null for absent details. IDs come from trusted application state, not LLM output. Normalize relative dates using explicit demo date and Asia/Kolkata timezone. Decision: visit_id, decision, technician_id, previous_slot, new_slot, reason, human_handoff. One-line reason must match actual rule outcome.

## Database design
PostgreSQL tables: customers(id,name,language,do_not_call); technicians(id,name,skills,active); technician_slots(id,technician_id,visit_date,start_time,end_time); visits(id,customer_id,appliance,status); waiting_list(id,customer_id,appliance,priority,preferred_slot,created_at,status); call_responses(id,visit_id,event_id,attempt,response,created_at); final_schedule(id,visit_id,slot_id,status); handoff_cases(id,visit_id,reason,priority,status); optional outbox_events(id,event_type,payload,delivery_status). Add foreign keys, timestamps, indexes, unique event IDs. Predefined slots must not overlap per technician. Use partial unique indexes:
```sql
CREATE UNIQUE INDEX uq_active_slot ON final_schedule(slot_id) WHERE status IN ('reserved','confirmed','pending');
CREATE UNIQUE INDEX uq_active_visit ON final_schedule(visit_id) WHERE status IN ('reserved','confirmed','pending');
```
Lock relevant visit and slots in consistent order; recheck availability in transaction; release old slot and assign replacement atomically; rollback on conflict. If arbitrary durations allowed use exclusion constraints. Waitlist sorted by priority then creation time, compatible skill and preference, acceptance required. Never lose original booking on failed reschedule.
```sql
SELECT t.name AS technician,s.start_time,s.end_time,c.name AS customer,v.appliance,fs.status
FROM final_schedule fs JOIN technician_slots s ON fs.slot_id=s.id
JOIN technicians t ON s.technician_id=t.id JOIN visits v ON fs.visit_id=v.id
JOIN customers c ON v.customer_id=c.id
WHERE s.visit_date=CURRENT_DATE+1 AND fs.status IN ('confirmed','reserved','pending')
ORDER BY t.name,s.start_time;
```
MongoDB collections: call_transcripts, extracted_details, agent_decisions, execution_logs. Include run_id, visit_id, customer_id, timestamps, transcript, details, decision, reason, human_handoff. Use unique event keys for idempotent upserts.
```javascript
db.agent_decisions.find({human_handoff:true})
```
PostgreSQL guarantees booking integrity; MongoDB supports evolving conversation documents. No cross-database atomicity claim. Persist authoritative events and retry log synchronization; document any remaining limitations.

## Repository target
backend/app/{agents,graph,services,rag,database,schemas,api}; backend/tests; backend/migrations; frontend/src/{components,pages,services}; data; docs; scripts; docker-compose.yml; .env.example; README.md. Keep business rules separate from model prompts and API routes.
