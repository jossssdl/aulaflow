# Gemini Imports

## Responsabilidad

Gemini API es un extractor de datos para AulaFlow. No asigna aulas, no optimiza horarios y no decide cambios. Su salida se usa como borrador revisable.

## Variables de entorno

```env
GEMINI_API_KEY=""
GEMINI_MODEL="gemini-2.5-flash"
```

`GEMINI_API_KEY` solo se usa en backend. Nunca debe exponerse con prefijo `NEXT_PUBLIC_`.

En desarrollo local, AulaFlow lee variables desde `apps/web/.env.local` y tambien desde `.env` en la raiz del monorepo. El modelo se normaliza antes de llamar a Gemini, por lo que valores como `3.1 flash lite` se envian como `gemini-3.1-flash-lite`.

## Endpoint

`POST /api/imports/analyze`

Entrada:

- `multipart/form-data`
- campo `file`
- formatos: PDF, imagen, `.xlsx`, `.csv`

Salida:

- `import_id`
- `summary`
- `session`
- `fallbackMessage` cuando no se detecta tabla valida

## Schema esperado

```json
{
  "document_type": "classroom_assignment_table",
  "confidence": 0.0,
  "detected_tables": [
    {
      "table_name": "Asignacion de aulas",
      "columns_detected": [],
      "rows": [
        {
          "group_name": "LAM 2 M",
          "teacher_name": null,
          "program_code": "LAM",
          "semester": 2,
          "shift": "M",
          "student_count": 47,
          "weekly_schedule": {
            "monday": {
              "start_time": "07:00",
              "end_time": "13:00",
              "raw_value": "7:00 A 13:00"
            },
            "tuesday": null,
            "wednesday": null,
            "thursday": null,
            "friday": null
          },
          "assigned_room": {
            "name": "1 C",
            "building": "C",
            "capacity": 40
          },
          "observation": "",
          "special_room_type": null,
          "row_confidence": 0.0,
          "issues": []
        }
      ]
    }
  ],
  "global_issues": [],
  "normalization_notes": []
}
```

## Prompt interno

El prompt pide:

- Detectar tablas relacionadas con asignacion de aulas.
- Extraer todos los grupos visibles.
- No inventar datos.
- Usar `null` si un campo no existe.
- Conservar `raw_value`.
- Normalizar horarios y dias.
- Detectar maestro/profesor/docente si aparece, sin inventarlo.
- Detectar observaciones como ingles, maestria, camara Gesell, computo o aulas especiales.
- Agregar `issues` cuando haya duda.
- Devolver unicamente JSON valido.

## Conversion a AulaFlow

El modulo `apps/web/src/lib/imports/gemini-extractor.ts`:

- Valida archivo y tamano.
- Llama a Gemini.
- Valida el JSON.
- Convierte filas a `ImportEditableRow`.
- Construye `SolvePayload` mediante el parser existente, incluyendo `teacher_id`, restricciones operativas y distancias desde estacionamiento cuando esten configuradas.

El solver Python recibe el payload ya normalizado y aplica reglas obligatorias y preferencias.
