# Fase 15 — Plataforma de extensibilidad (especificación)

## T15.1 — API pública, claves/OAuth2, límites y SDK

- **Clientes de API** (`api_clients`, migración `0076_api_access.sql`; `modules/iam/api-access.*`): principal de servicio ligado a una empresa, con alcances = códigos de permiso, límite por minuto, vencimiento y estado. Secreto `xs_…` solo en hash SHA-256; se muestra una vez; rotación y revocación inmediatas.
- **Autenticación** (`AuthGuard`): `Bearer xs_…` (clave) o token OAuth2 `client_credentials` (`POST /oauth/token`, JWT HS256 con propósito `api`, 1 h; revocar el cliente lo invalida porque cada petición revalida el cliente). Las personas siguen usando sus tokens normales.
- **Seguridad:** no se pueden otorgar alcances `iam.*`/`api.*`/licencias ni que el creador no posea; el cliente solo ve su empresa (cabecera distinta → 403); la auditoría atribuye a `api:<clientId>`.
- **Límites y uso:** ventana fija de 1 min en memoria por cliente, cabeceras `X-RateLimit-*`, 429 + `Retry-After`; uso diario acumulado en memoria y volcado cada 10 s a `api_usage`.
- **Versionado:** `/api/v1` + `X-API-Version`; política de compatibilidad en `docs/api/public-api.md`.
- **SDK** `packages/sdk` (`@xerp/sdk`): cliente sin dependencias con renovación de token, reintentos, errores tipados y paginación; pruebas con `fetch` simulado. **Documentación** `docs/api/public-api.md` + Swagger (`/docs`) con esquema Bearer.
- **Pantalla:** *Administración → Acceso por API*.

**Límites v1:** el límite por minuto es por proceso (con varias réplicas el límite efectivo se multiplica; un contador compartido en Redis queda para despliegues multinodo); no hay alcances de solo-lectura derivados ni OAuth2 con usuario final (authorization code/PKCE); el SDK es un cliente genérico, no tiene métodos tipados por endpoint (los tipos de `apps/web/src/api/schema.d.ts` se pueden usar con `openapi-fetch`); algunas tablas antiguas guardan `created_by` sin relación a usuarios, por lo que las acciones del cliente se registran bien en auditoría pero no aparecen como un usuario humano en listados de «creado por».
