# Arquitectura

## Objetivo

Construir una plataforma SaaS multi-institucion para registrar aulas, grupos, horarios y restricciones, ejecutar un solver de asignacion y auditar los resultados.

La primera version opera con una sola escuela, pero todos los contratos, tablas y payloads incluyen `institution_id` para habilitar multi-tenancy sin reescrituras.

## Monorepo

```text
apps/web
  Next.js App Router
  Importacion inteligente con Gemini API y Validador determinista TypeScript
  Pantallas de modo basico, configuracion, importacion y tecnico

apps/solver-api
  FastAPI, Pydantic y motor heuristico de asignacion en Python

packages/shared
  Tipos TypeScript del contrato de asignacion
  Utilidades ligeras compartidas por la UI

docs
  Modelo, reglas, roadmap, integracion de Gemini y arquitectura
```

## Flujo de asignacion

1. El usuario carga o edita grupos, aulas, horarios y restricciones en `apps/web`.
2. La web prepara un payload normalizado con `institution_id`.
3. `apps/web` llama a `/api/imports/solve` o al flujo de corridas.
4. El backend llama a `solver-api` para validar y proponer aulas.
5. La interfaz usa el validador TypeScript determinista local (`validator.ts`) para revisar cambios manuales sin esperar otra corrida.
6. La respuesta se retorna con el formato estandar unificado.
7. La web muestra resultados, conflictos, sugerencias y datos técnicos de ejecución.
8. Si se cuenta con una base de datos conectada, cada corrida se persiste en PostgreSQL.

## Flujo de corridas Fase 3

La ruta `/assignment-runs` usa un flujo server-side mas cercano al producto final:

1. `apps/web` intenta leer `groups`, `rooms`, `schedules`, `current_assignments`, `assignment_rules`, `teacher_constraints` y `room_blocks` desde PostgreSQL/Supabase.
2. Si `DATABASE_URL` no existe o la lectura falla, usa datos mock de Fase 3.
3. `apps/web` construye el payload normalizado con `institution_id` y `academic_period_id`.
4. `apps/web` ejecuta el motor local de Gemini + Validador TS en `/api/assignments/run`.
5. El validador local de TypeScript evalúa las asignaciones y propone alternativas usando el proposer de Gemini.
6. Si la fuente fue base de datos, la web guarda la corrida en:
   - `assignment_runs`
   - `assignments`
   - `assignment_conflicts`
   - `assignment_warnings`
7. La pantalla muestra resumen, asignaciones, conflictos, advertencias y explicaciones.

## Flujo de importacion Fase 4

1. `/imports` recibe PDF, imagen, Excel o CSV.
2. `POST /api/imports/analyze` valida el archivo y llama a Gemini API (a través del módulo `document-extractor.ts`).
3. Gemini detecta tablas de asignacion de aulas y devuelve JSON estructurado.
4. `apps/web` valida el JSON, normaliza horarios y lo convierte a `groups`, `rooms`, `schedules` y `current_assignments`.
5. `/imports/[id]/review` permite corregir datos detectados; no existe mapeo manual obligatorio de columnas.
6. `Aprobar importacion` llama a `POST /api/imports/approve` para persistir grupos, aulas, horarios y asignaciones actuales.
7. `Ejecutar solver` llama a `POST /api/imports/solve`, que invoca `solver-api` para generar propuesta de distribucion.
8. El solver y el validador determinista calculan conflictos y advertencias.
9. Cuando hay `DATABASE_URL`, se guardan corrida, asignaciones, conflictos y advertencias.

La importacion tambien genera la relacion grupo-horario-maestro cuando el archivo trae maestro/profesor/docente, o cuando el usuario lo captura en revision. Las restricciones de maestro son operativas: planta baja, elevador, evitar traslados largos, equipo requerido y distancia desde estacionamiento de maestros por edificio.

## Flujo de revision final Fase 5

1. `/imports/[id]/review` muestra los resultados del solver en una tabla administrativa.
2. Cada horario muestra grupo, alumnos, aula actual, aula sugerida, aula final, capacidad, conflictos, advertencias y explicacion.
3. El usuario puede aceptar una sugerencia o elegir otra aula manualmente.
4. Cada cambio manual se valida inmediatamente en el navegador (en cliente) contra capacidad, disponibilidad, tipo de aula, reservas especiales, caracteristicas requeridas y bloqueos usando el validador TypeScript local (`validator.ts`).
5. `Exportar CSV` genera un archivo con grupo, alumnos, dias, aula final, capacidad, observaciones y estado.
6. `Aprobar asignacion final` garantiza primero que la importacion este persistida y luego llama a `POST /api/imports/finalize`.
7. El backend guarda asignaciones finales como `accepted`, marca la corrida como `approved` y registra `approved_at`.
8. `approved_by_user_id` queda preparado para autenticacion futura; actualmente se guarda `null`.

## Multi-institucion

Principios iniciales:

- Todas las entidades persistentes llevan `institution_id`.
- Las consultas de la web siempre filtran por la institucion activa.
- Supabase debe usar Row Level Security por `institution_id`.
- El motor de asignación no debe mezclar entidades de distintas instituciones dentro de una corrida.
- Los usuarios pueden pertenecer a una o mas instituciones mediante una tabla de membresias.

## Servicios

### Web

Responsabilidades:

- Autenticacion y seleccion de institucion activa.
- CRUD de catalogos.
- Validacion ligera de formularios.
- Extraccion inteligente de documentos con Gemini API en backend.
- Validación determinista de reglas operativas en TypeScript (en backend y frontend).
- Presentacion de conflictos, advertencias y explicaciones.

### Solver API (Python)

Responsabilidades:

- Motor heuristico de asignacion y validacion de reglas obligatorias/preferencias.
- Considerar capacidad, horarios, reservas, bloqueos, tipos de aula, restricciones operativas de maestros y distancias entre edificios.

### Base de datos

Responsabilidades:

- Persistir catalogos, reglas, restricciones y horarios.
- Persistir corridas y asignaciones.
- Persistir el payload y la respuesta para auditoria tecnica.

## n8n

n8n queda fuera del motor principal. Se puede integrar despues para automatizaciones externas como:

- Notificar asignaciones finales.
- Sincronizar calendarios.
- Importar archivos recurrentes.
- Enviar reportes a direccion academica.

## Decisiones iniciales

- El solver comienza como heuristica determinista, no como optimizacion matematica completa.
- Las reglas obligatorias bloquean asignaciones.
- Las preferencias suman costo y generan advertencias.
- La UI inicial usa datos semilla y el contrato real del solver.
- El modelo de datos separa reglas operativas de datos sensibles; no se guardan diagnosticos medicos.
