import { Buffer } from "node:buffer";
import { buildDocumentParts, validateImportFile } from "@/lib/imports/gemini-extractor";

// Definición de tipos para la integración con Gemini
export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export type AnalyzeDocumentInput = {
  fileName: string;
  mimeType: string;
  data: Buffer;
  apiKey: string;
  model: string;
};

// Prompt del sistema para el extractor inteligente de AulaFlow
export const GEMINI_IMPORT_SYSTEM_PROMPT = `
Eres el extractor de documentos de AulaFlow. Tu tarea es detectar tablas relacionadas con asignacion de aulas escolares y convertirlas al JSON solicitado.

Reglas:
- Detecta tablas relacionadas con asignacion de aulas, horarios, grupos y salones.
- Extrae todos los grupos visibles.
- No inventes datos. Si un campo no existe, usa null.
- Si un Excel trae tablas separadas en la misma hoja, NO las mezcles por numero de fila.
- Si la tabla de grupos no tiene una columna de aula pegada a los dias, assigned_room debe ser null.
- Una tabla separada de "Aula / Capacidad maxima / Observacion" es catalogo de aulas disponibles, no asignacion actual de grupos.
- Las reservas especiales como "Aula 5 C / Maestria" aplican al aula indicada, no al grupo que este en la misma fila.
- Conserva el texto original de horarios en raw_value cuando sea posible.
- Convierte horarios como "7:00 A 13:00" a start_time "07:00" y end_time "13:00".
- Normaliza dias a monday, tuesday, wednesday, thursday, friday.
- Detecta observaciones como ingles, maestria, camara Gesell, computo, laboratorio o aulas especiales.
- Detecta edificio desde aulas como "1 C", "Aula 10 B" o "Camara Gesell C".
- Si hay duda, agrega issues en la fila.
- Gemini solo extrae y normaliza datos; no decidas reasignaciones de aula.
- Devuelve unicamente JSON valido con el schema indicado.
`.trim();

// Claves de los días de la semana
const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday"] as const;

// Schema JSON esperado para la extracción de documentos escolares
export const GEMINI_IMPORT_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    document_type: { type: "string" },
    confidence: { type: "number" },
    detected_tables: {
      type: "array",
      items: {
        type: "object",
        properties: {
          table_name: { type: ["string", "null"] },
          columns_detected: {
            type: "array",
            items: { type: "string" },
          },
          rows: {
            type: "array",
            items: {
              type: "object",
              properties: {
                group_name: { type: ["string", "null"] },
                program_code: { type: ["string", "null"] },
                semester: { type: ["integer", "null"] },
                shift: { type: ["string", "null"] },
                student_count: { type: ["integer", "null"] },
                weekly_schedule: {
                  type: "object",
                  properties: Object.fromEntries(
                    DAY_KEYS.map((day) => [
                      day,
                      {
                        type: ["object", "null"],
                        properties: {
                          start_time: { type: ["string", "null"] },
                          end_time: { type: ["string", "null"] },
                          raw_value: { type: ["string", "null"] },
                        },
                        required: ["start_time", "end_time", "raw_value"],
                      },
                    ]),
                  ),
                  required: DAY_KEYS,
                },
                assigned_room: {
                  type: ["object", "null"],
                  properties: {
                    name: { type: ["string", "null"] },
                    building: { type: ["string", "null"] },
                    capacity: { type: ["integer", "null"] },
                  },
                  required: ["name", "building", "capacity"],
                },
                observation: { type: ["string", "null"] },
                special_room_type: { type: ["string", "null"] },
                row_confidence: { type: "number" },
                issues: {
                  type: "array",
                  items: { type: "string" },
                },
              },
              required: [
                "group_name",
                "program_code",
                "semester",
                "shift",
                "student_count",
                "weekly_schedule",
                "assigned_room",
                "observation",
                "special_room_type",
                "row_confidence",
                "issues",
              ],
            },
          },
        },
        required: ["table_name", "columns_detected", "rows"],
      },
    },
    global_issues: {
      type: "array",
      items: { type: "string" },
    },
    normalization_notes: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: [
    "document_type",
    "confidence",
    "detected_tables",
    "global_issues",
    "normalization_notes",
  ],
};

/**
 * Normaliza el nombre del modelo de Gemini para asegurar compatibilidad con la API oficial.
 */
export function normalizeGeminiModelName(value?: string | null): string {
  const defaultModel = "gemini-2.5-flash";
  const raw = (value ?? defaultModel).trim();
  if (!raw) {
    return defaultModel;
  }

  let normalized = raw
    .replace(/^models\//i, "")
    .toLowerCase()
    .replace(/[_\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  if (/^\d/.test(normalized)) {
    normalized = `gemini-${normalized}`;
  }

  if (!normalized.startsWith("gemini-")) {
    normalized = `gemini-${normalized}`;
  }

  return normalized;
}

/**
 * Construye la petición para la API de Gemini.
 */
function buildGeminiRequest(parts: GeminiPart[], mode: "current" | "legacy") {
  const generationConfig =
    mode === "current"
      ? {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseJsonSchema: GEMINI_IMPORT_RESPONSE_SCHEMA,
        }
      : {
          temperature: 0.1,
          response_mime_type: "application/json",
          response_json_schema: GEMINI_IMPORT_RESPONSE_SCHEMA,
        };

  return {
    contents: [
      {
        role: "user",
        parts,
      },
    ],
    generationConfig,
  };
}

/**
 * Elimina las vallas de código markdown (ej. ```json ... ```) si Gemini las incluye.
 */
function stripJsonFences(text: string): string {
  return text
    .replace(/^```json\s*/i, "")
    .replace(/```$/, "")
    .trim();
}

/**
 * Parsea el texto devuelto por la API de Gemini a un objeto JSON.
 */
function parseGeminiJsonResponse(response: unknown): unknown {
  if (typeof response !== "object" || response === null) {
    throw new Error("Respuesta inválida de Gemini.");
  }

  const responseRecord = response as Record<string, unknown>;
  const candidates = Array.isArray(responseRecord.candidates) ? responseRecord.candidates : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
  const content = first?.content as Record<string, unknown> | undefined;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const firstPart = parts[0] as Record<string, unknown> | undefined;
  const text = (firstPart?.text as string ?? "").trim();

  if (!text) {
    throw new Error("Gemini no regresó texto JSON.");
  }

  return JSON.parse(stripJsonFences(text));
}

/**
 * Llama a la API de Gemini para analizar un documento y extraer datos estructurados de asignación de aulas.
 */
export async function extractDocumentData({
  fileName,
  mimeType,
  data,
  apiKey,
  model,
}: AnalyzeDocumentInput): Promise<unknown> {
  const normalizedModel = normalizeGeminiModelName(model);
  
  const normalizedMimeType = validateImportFile(fileName, mimeType, data.byteLength);
  const parts = await buildDocumentParts(fileName, normalizedMimeType, data) as GeminiPart[];

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(normalizedModel)}:generateContent`;
  const body = buildGeminiRequest(parts, "current");

  let response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(body),
    cache: "no-store",
  });

  // Reintento en modo legacy si el servidor devuelve un error de validación del schema
  if (!response.ok && response.status === 400) {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(buildGeminiRequest(parts, "legacy")),
      cache: "no-store",
    });
  }

  const dataJson = await response.json();
  if (!response.ok) {
    const errorDetails = dataJson?.error?.message ?? "Error desconocido en la API de Gemini.";
    throw new Error(`Error de Gemini: ${errorDetails}`);
  }

  return parseGeminiJsonResponse(dataJson);
}
