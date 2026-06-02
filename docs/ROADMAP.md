# Roadmap

## Fase 0 - Base tecnica

- Monorepo con `apps/web`, `apps/solver-api` y `packages/shared`.
- Documentacion inicial de arquitectura, reglas, roadmap y datos.
- Contrato JSON estable para el solver.
- UI inicial con datos semilla.
- Solver heuristico minimo con conflictos, advertencias y explicaciones.

## Fase 1 - Modo basico

- CRUD de aulas.
- CRUD de grupos.
- CRUD de horarios.
- Validacion de conflictos antes de asignar.
- Ejecucion manual del solver.
- Exportacion CSV/XLSX.
- Persistencia de corridas en PostgreSQL/Supabase.

## Fase 2 - Modelo de datos y configuracion

- Migraciones SQL iniciales para PostgreSQL/Supabase.
- Seed de escuela demo con edificios, aulas, grupos, horarios, reglas, bloqueos y reservas especiales.
- Modelo multi-institucion preparado con `institution_id`.
- Restricciones operativas de profesores sin datos medicos sensibles.
- Administracion de edificios.
- Matriz de distancias entre edificios.
- Catalogo de tipos de aula.
- Restricciones de aulas.
- Restricciones operativas de profesores.
- Pesos configurables para preferencias.
- Versionado de reglas por periodo academico.

## Fase 3 - Motor de validacion y asignacion basica

- Endpoint `POST /solve` con validacion de asignaciones actuales.
- Propuestas de aulas alternativas cuando hay capacidad insuficiente, reserva incompatible, bloqueo o traslape.
- Pantalla `/assignment-runs` para ejecutar el solver y revisar resultados.
- Backend web que construye payload desde PostgreSQL/Supabase o mock.
- Persistencia de corridas en `assignment_runs`, `assignments`, `assignment_conflicts` y `assignment_warnings` cuando hay `DATABASE_URL`.
- Resumen final con asignaciones conservadas, generadas, sugeridas, conflictos y advertencias.

## Fase 4 - Importacion inteligente y edicion manual

- [x] Pantalla `/imports` para cargar PDF, imagen, `.xlsx` y `.csv`.
- [x] Endpoint `POST /api/imports/analyze` para analizar documentos con Gemini API.
- [x] Schema JSON esperado para tablas de asignacion de aulas.
- [x] Validacion del JSON recibido y conversion a payload del solver.
- [x] Revisión en `/imports/[id]/review`.
- [x] Corrección manual de datos detectados, sin mapeo manual obligatorio.
- [x] Cobertura detectada del archivo: aulas, capacidades, grupos, alumnos, horarios, observaciones y maestros.
- [x] Relacion grupo-horario-maestro cuando el archivo trae docente o se captura en revision.
- [x] Confianza general, confianza por fila, advertencias y fallback si no hay tabla valida.
- [x] Edicion manual de aula asignada por horario.
- [x] Validacion de cambios contra capacidad, reserva y disponibilidad.
- [x] Ejecución de propuesta inteligente con la API de Gemini e integración del validador TypeScript determinista local (Fase MVP funcional sin dependencias de Python).
- [x] Pruebas basicas de normalizacion, grupo, edificio, JSON Gemini y payload.
- [x] Persistencia transaccional en PostgreSQL de aulas, grupos, horarios y asignaciones cuando hay base configurada.

## Fase 5 - Revision visual y aprobacion final

- [x] Vista de resultados del solver con grupo, alumnos, aula actual, aula sugerida, aula final, conflictos, advertencias y explicacion.
- [x] Estados visuales: correcto, advertencia, conflicto y sin asignacion.
- [x] Aceptacion de sugerencias del solver.
- [x] Cambio manual de aula por horario.
- [x] Validacion inmediata de capacidad, disponibilidad, aula especial y aulas bloqueadas.
- [x] Validacion de restricciones operativas de maestro y distancia desde estacionamiento a edificio.
- [x] Boton `Aprobar asignacion final`.
- [x] Persistencia de asignaciones finales como `accepted`.
- [x] Estado `approved` en `assignment_runs` con `approved_at` y `approved_by_user_id` preparado.
- [x] Exportacion basica CSV para personal administrativo.

## Fase 6 - Modo tecnico

- Historial de ejecuciones.
- Payload enviado al solver.
- Respuesta del solver.
- Logs por corrida.
- Comparacion entre corridas.
- Diagnostico de restricciones imposibles.

## Fase 7 - SaaS multi-institucion

- Autenticacion.
- Organizaciones e invitaciones.
- Roles por institucion.
- RLS completo en Supabase.
- Importadores CSV/XLSX por institucion.
- Auditoria de cambios.

## Fase 8 - Solver avanzado

- Modo semi-automatico con aulas bloqueadas manualmente.
- Reasignacion parcial.
- Pesos por institucion.
- Optimizacion por lotes.
- Explicaciones por regla.
- Simulaciones por variacion de alumnos.

## Fase 9 - Automatizaciones externas

- n8n para notificaciones, sincronizaciones y reportes.
- Webhooks de asignacion aprobada.
- Integraciones con calendarios y sistemas escolares.
