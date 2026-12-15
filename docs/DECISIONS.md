# Architecture Decision Records

## ADR-001 — Stack (2026-12-15)
TypeScript everywhere; NestJS (API), React + Vite (web), PostgreSQL 16, Redis + BullMQ, pnpm workspaces, Vitest.
Rationale: single language, modular framework matching "modular monolith", no license cost.

## ADR-002 — Database access and migrations (2026-12-15)
Plain SQL migrations (`apps/api/src/db/migrations/NNNN_name.sql`, with an optional `-- down` section) applied by a small
transactional runner, plus `pg` for access. Rationale: accounting needs exact control over constraints, triggers and
numeric types; SQL migrations are reviewable and portable. A query builder (Kysely/Drizzle) may be added per module later.

## ADR-003 — API conventions (2026-12-15)
Global prefix `/api/v1`; `/health` and `/health/ready` unprefixed. Errors use the envelope `{ error: { code, message } }`.
Structured JSON logs (pino) with auth headers redacted. CommonJS output for NestJS decorator metadata.

## ADR-004 — UI design language (2026-12-15)
Neutral grey/white palette, dark slate sidebar, one restrained blue accent; dense tables; no decorative colour.
Reference patterns: Oracle Fusion / SAP Fiori / Dynamics 365 (left module navigation, global search, entity switcher, KPI row, data tables).
