# Reporteador Salesforce

Base de proyecto para un reporteador web escalable:
- `backend`: API de alto rendimiento con `Fastify + TypeScript`.
- `frontend`: UI de reportes con `React + Vite + TypeScript`.
- Integración inicial con Salesforce para consultar objetos, campos y ejecutar reportes personalizados (SOQL).

## Arquitectura

### Backend (`/backend`)
- Enfoque modular por dominio:
  - `src/modules/salesforce`: conexión y metadatos de Salesforce.
  - `src/modules/reports`: validación de payload, construcción SOQL y ejecución.
- Principios de escalabilidad:
  - Tipado estricto con TypeScript.
  - Validación de entrada con `zod`.
  - Sanitización de identificadores para evitar inyección en SOQL.
  - CORS configurable por entorno.
- Endpoints:
  - `GET /health`
  - `GET /api/salesforce/objects`
  - `GET /api/salesforce/objects/:objectName/fields`
  - `POST /api/reports/run`
  - `POST /api/reports/suggestions`

### Frontend (`/frontend`)
- Constructor visual de reportes:
  - Selección de objeto Salesforce.
  - Reporte multi-objeto en una sola ejecución (objeto principal + objetos relacionados).
  - Selección de campos.
  - Filtros avanzados con operadores extendidos, `AND/OR` y agrupación por paréntesis.
  - Orden y límite.
  - Vistas: tabla, barras, líneas, pie chart y KPI.
  - Exportaciones: PNG, PDF, Excel (XLSX), CSV y diagrama SVG.
  - Pestaña de sugerencias automáticas basada en relaciones entre objetos y campos comunes.
  - Plantillas guardadas en `localStorage`.
- Separación de responsabilidades:
  - `src/api.ts`: contrato HTTP con backend.
  - `src/types.ts`: modelos compartidos en frontend.
  - `src/App.tsx`: flujo de UI.

## Requisitos

- Node.js 20+ (recomendado 22)
- npm 10+

## Configuración

1. Backend:
```bash
cd backend
cp .env.example .env
```

2. Ajusta `backend/.env` con tus credenciales Salesforce:
- `SF_LOGIN_URL`
- `SF_USERNAME`
- `SF_PASSWORD`
- `SF_SECURITY_TOKEN`

3. Frontend:
```bash
cd ../frontend
cp .env.example .env
```

## Ejecutar local

1. Backend:
```bash
cd backend
npm install
npm run dev
```

2. Frontend:
```bash
cd frontend
npm install
npm run dev
```

- Frontend: `http://localhost:5173`
- Backend: `http://localhost:4001`

## Build producción

Backend:
```bash
cd backend
npm run build
npm run start
```

Frontend:
```bash
cd frontend
npm run build
npm run preview
```

## Docker

```bash
docker compose up --build
```

## Siguiente evolución recomendada

1. Persistir plantillas y reportes en base de datos (PostgreSQL) en lugar de `localStorage`.
2. Agregar autenticación (JWT/OAuth2) y control de acceso por roles.
3. Implementar cola de trabajos para reportes pesados (BullMQ + Redis).
4. Añadir cache de metadatos Salesforce para reducir latencia.
5. Incorporar pruebas automáticas (unitarias + integración + e2e).
