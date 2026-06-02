# Importacion de Datos

## Objetivo

Permitir que una escuela cargue PDF, imagen, Excel o CSV con informacion de asignacion de aulas. AulaFlow analiza el documento con Gemini API, extrae tablas escolares, normaliza los datos y muestra una revision manual antes de aprobar o proponer aulas.

Gemini se usa para la extraccion inicial del documento. La asignacion y validacion de conflictos siguen a cargo del motor de AulaFlow: `solver-api` en Python para propuestas y el validador determinista en TypeScript (`validator.ts`) para validar cambios manuales en la interfaz. Gemini no decide que aula asignar.

## Formatos soportados

- `.pdf`
- `.png`, `.jpg`, `.jpeg`, `.webp`
- `.xlsx`
- `.csv`

Para Excel y CSV, el backend puede convertir la tabla a texto estructurado antes de enviarla a Gemini. Para PDF e imagenes, el archivo se envia como contenido multimodal.

## Flujo principal

1. El usuario abre `/imports`.
2. Sube un documento.
3. `POST /api/imports/analyze` valida tipo y tamano.
4. El backend llama a Gemini API (vía `document-extractor.ts`) con un prompt interno y schema JSON.
5. El backend valida el JSON recibido.
6. AulaFlow convierte filas detectadas a `groups`, `rooms`, `schedules`, `current_assignments`, maestros y parametros operativos cuando existan.
7. La web muestra confianza, advertencias, filas detectadas y cobertura del archivo: aulas, capacidad, grupos, alumnos, horarios, observaciones y maestros.
8. `/imports/[id]/review` permite corregir datos y configurar restricciones operativas, no mapear columnas.
9. `Aprobar importacion` guarda grupos, aulas, horarios y asignaciones actuales.
10. `Ejecutar solver` llama a `/api/imports/solve`, que construye el payload y llama a `solver-api` para proponer aulas, guardando la corrida cuando hay base disponible.
11. El usuario revisa resultados, acepta sugerencias o cambia aulas manualmente.
12. `Aprobar asignacion final` guarda la version final aceptada.

## Edicion manual

La revision permite corregir:

- Grupo.
- Maestro asignado.
- Total de alumnos.
- Horarios de lunes a viernes.
- Aula.
- Capacidad.
- Observacion.
- Aula asignada por horario.
- Restricciones operativas por maestro: planta baja, elevador, evitar traslados largos y equipo requerido.
- Distancia desde estacionamiento de maestros a edificios.

Tambien muestra confianza por fila y problemas detectados por Gemini.

## Revision visual y aprobacion final

Despues de ejecutar el solver, `/imports/[id]/review` muestra:

- Grupo.
- Total de alumnos.
- Horario.
- Aula actual.
- Aula sugerida.
- Aula final.
- Capacidad.
- Conflictos.
- Advertencias.
- Explicacion.

Estados visuales:

- Correcto.
- Advertencia.
- Conflicto.
- Sin asignacion.

La aprobacion final llama a `POST /api/imports/finalize`. Cuando hay base de datos:

- Guarda asignaciones finales con estado `accepted`.
- Marca `assignment_runs.status = 'approved'`.
- Guarda `approved_at`.
- Deja `approved_by_user_id` preparado para autenticacion futura.

La exportacion CSV incluye grupo, maestro, alumnos, lunes a viernes, aula final, capacidad, observaciones y estado.

## Fallback

Si Gemini no detecta una tabla valida, la UI muestra:

`No se pudo detectar una tabla valida. Sube un archivo mas claro o corrige los datos manualmente.`

El mapeo manual de columnas ya no es el flujo principal.

## Persistencia

- Los drafts se guardan como sesion de importacion para revision.
- En modo local/demo, la revision se conserva en `localStorage`.
- Si `DATABASE_URL` existe, `/api/imports/approve` persiste en PostgreSQL:
  - `rooms`
  - `groups`
  - `schedules`
  - `assignments`
  - `assignment_runs`
- `/api/imports/solve` guarda la corrida, conflictos y advertencias cuando la base esta disponible.

## Pruebas

La suite de importacion cubre:

- Normalizar horarios como `7:00 A 13:00`.
- Detectar programa, semestre y turno desde `LAM 2 M`.
- Detectar edificio desde `1 C`.
- Validar JSON de Gemini.
- Convertir filas detectadas a payload valido del solver.
- Generar `teacher_id` por maestro y `building_distances` desde estacionamiento de maestros.
