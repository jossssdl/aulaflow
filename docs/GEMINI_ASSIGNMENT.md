# Asignación Inteligente con Gemini API

AulaFlow implementa un motor inteligente y simplificado para proponer distribuciones de aulas a través de la API de Gemini, complementado con un validador local determinista escrito en TypeScript.

Esta arquitectura elimina la dependencia directa del motor resolvedor de Python (`solver-api`), permitiendo ejecutar el MVP de manera rápida, ligera y con dependencias mínimas en entornos de desarrollo y producción.

---

## Flujo del MVP

El flujo completo para la asignación y validación de aulas opera de la siguiente manera:

```mermaid
graph TD
    A[Documento Escolar: Excel/CSV/PDF] --> B[Gemini Document Extraction]
    B --> C[Datos Normalizados: SolvePayload]
    C --> D[Gemini Assignment Proposer]
    D --> E[Propuesta de Aulas: assignments]
    E --> F[Validador Determinista en TypeScript]
    F --> G[Revisión Manual: Panel UI]
    G --> H[Edición Manual y Re-validación Local]
    H --> I[Aprobación Final y Persistencia en DB]
```

1. **Extracción**: El documento subido es procesado por `/api/imports/analyze` para extraer grupos, horarios y aulas preliminares.
2. **Propuesta Inteligente**: Se envían las aulas, grupos, horarios y restricciones a la API de Gemini a través de `/api/assignments/propose` para obtener una propuesta inicial.
3. **Validación Determinista**: El backend de Next.js ejecuta `validator.ts` sobre la propuesta recibida, determinando conflictos duros y advertencias.
4. **Revisión y Aprobación**: El usuario revisa los conflictos visualmente en la pantalla `/imports/[id]/review`, puede realizar ajustes manuales en caliente (los cuales se re-validan en tiempo real en el navegador), y finalmente aprueba la asignación definitiva.

---

## Módulo: `assignment-proposer.ts`

El módulo `apps/web/src/lib/gemini/assignment-proposer.ts` es el encargado de empaquetar el estado escolar y enviarlo al modelo inteligente.

### Prompt del Sistema

El modelo de lenguaje es configurado con directivas específicas para actuar como el planeador académico:

*   **Capacidad**: El tamaño del grupo no debe exceder el aforo del aula asignada.
*   **Sin traslapes**: Ningún aula o grupo debe tener colisiones de horario (duplicidades en el mismo día y hora).
*   **Aulas especiales**: Preferir aulas que correspondan a necesidades especiales como laboratorios, inglés o maestrías.
*   **Restricciones de profesores**: Ubicar a los profesores en planta baja si tienen movilidad reducida.
*   **Proximidad**: Asignar aulas en el edificio preferido del grupo.

### Schema JSON de Salida

Se fuerza a Gemini a responder bajo una estructura JSON estricta para una integración segura:

```json
{
  "type": "object",
  "properties": {
    "assignments": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "schedule_id": { "type": "string" },
          "room_id": { "type": ["string", "null"] },
          "explanation": { "type": "string" }
        },
        "required": ["schedule_id", "room_id", "explanation"]
      }
    }
  },
  "required": ["assignments"]
}
```

---

## Módulo: `validator.ts` (Validador en TypeScript)

El validador local determinista (`apps/web/src/lib/assignment/validator.ts`) evalúa con código puro (sin llamadas a IA) si la distribución propuesta o editada por el usuario cumple con las reglas escolares.

### Reglas Duras (Conflicts)
*   `invalid_schedule_time`: Rangos de hora incorrectos o días inválidos.
*   `capacity_required`: Capacidad del aula menor que los alumnos esperados del grupo.
*   `room_type_required` / `reservation_mismatch`: Aula especial asignada a grupos no compatibles o violaciones de reservas.
*   `room_blocked`: Intentar usar un aula que tiene un bloqueo activo registrado.
*   `required_features`: Falta de proyectores, computadoras u otras características obligatorias.
*   `teacher_requires_ground_floor`: El profesor requiere planta baja pero se le asignó un aula en piso > 0.
*   `teacher_requires_elevator`: El profesor requiere elevador pero el aula está en piso > 0 sin acceso.
*   `room_time_conflict`: Aula asignada a dos grupos en el mismo horario.
*   `group_time_conflict`: Grupo asignado a dos aulas diferentes en el mismo horario.

### Preferencias (Warnings)
*   `capacity_fit`: El aula desperdicia un porcentaje considerable de su aforo (>45%).
*   `avoid_large_room_waste`: Desperdicio crítico de aforo en aulas muy grandes (>72%).
*   `nearby_buildings`: El aula no pertenece al edificio preferido del grupo o cohorte.
*   `teacher_transfer`: El profesor debe trasladarse entre edificios separados en bloques de horario consecutivos.

---

## Variables de Entorno Requeridas

Asegúrese de configurar las siguientes variables en su archivo `.env` en la raíz del proyecto:

```env
# API Key oficial de Google AI Studio / Gemini
GEMINI_API_KEY=

# Modelo predeterminado para el análisis y la propuesta inteligente
GEMINI_MODEL="gemini-2.5-flash"

# URL de conexión a la base de datos PostgreSQL (local o Supabase)
DATABASE_URL=
```
