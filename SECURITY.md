# Security Policy

## Supported Versions

Security fixes are maintained on the latest `main` branch and release tag (`v1.0.0`).

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report potential issues privately through GitHub Security Advisories or contact the maintainer directly via [LinkedIn](https://linkedin.com/in/dhairya-kumar-a77b2b35b) / portfolio contact at [dhairya-portfolio.pages.dev](https://dhairya-portfolio.pages.dev).

Please include:

- A clear description of the issue and potential impact.
- Minimal reproduction steps or affected file paths.
- Suggested remediation (if known).

## Security Practices in This Project

- All secrets (`GOOGLE_API_KEY`, `LANGSMITH_API_KEY`, database credentials) belong only in local gitignored `.env` files — never in frontend `VITE_*` variables or committed code.
- User messages and retrieved RAG documents are treated as untrusted data with sanitization and deterministic guardrail enforcement (prompt injection, safety hazard, opt-out, and pricing checks).
- Database writes are executed exclusively by deterministic Python code with parameterized SQLAlchemy queries, row locks, partial unique indexes, and idempotent `event_id` constraints.
- Demonstration data is strictly synthetic; no real customer phone numbers or personal data are included.
