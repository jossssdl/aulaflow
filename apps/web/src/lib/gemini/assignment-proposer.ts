import type { SolvePayload } from "@aulas/shared";
import { normalizeGeminiModelName } from "./document-extractor";

// Prompt del sistema para el motor de asignaciones inteligente
export const GEMINI_PROPOSER_SYSTEM_PROMPT = `
Eres el motor inteligente de distribución de aulas de la agencia EINNOVACION MX para el sistema AulaFlow. Tu tarea es proponer una asignación completa y óptima de aulas para todos los bloques de horario (schedules) provistos.

DIRECTIVAS Y REGLAS DE ASIGNACIÓN:
1. ASIGNACIÓN COMPLETA: Es obligatorio asignar un 'room_id' válido a TODOS y cada uno de los 'schedules' listados en la sección de horarios. No dejes ningún bloque de horario sin asignar (con 'room_id' nulo o vacío) a menos que no exista en absoluto ningún aula disponible que pueda albergar el tamaño del grupo.
2. CONSISTENCIA SEMANAL DE GRUPOS: Para garantizar la estabilidad del grupo de alumnos, debes asignar la misma aula ('room_id') al mismo grupo ('group_id') para todos los días de la semana en que tenga clase, a menos que haya un conflicto insalvable de traslape con otro grupo que te obligue a asignarle otra aula diferente.
3. ENTENDIMIENTO DE TRASLAPES: Dos clases se traslapan únicamente si ocurren el MISMO día de la semana ('day') y sus horas de inicio y fin ('start_time' y 'end_time') se superponen. Los bloques de horario en días de la semana distintos (ej. Lunes y Martes) NO se traslapan en absoluto. Por lo tanto, pueden usar tranquilamente la misma aula sin conflicto.
4. CAPACIDAD DE AULA: La capacidad del aula asignada ('room.capacity') debe ser mayor o igual al tamaño del grupo ('Alumnos' en la descripción del horario). Bajo ninguna circunstancia asignes un grupo a un aula que tenga una capacidad inferior.
5. TIPOS DE AULA Y COMPATIBILIDAD: Si el horario o grupo requiere un tipo especial de aula (ej. 'computo', 'ingles', 'camara_gesell'), el aula asignada debe soportar ese tipo en sus tipos compatibles. Si el requerimiento es 'normal', cualquier aula normal o compatible es válida.
6. RESTRICCIONES DE PROFESORES: Si el profesor asignado al horario tiene restricciones operativas, debes cumplirlas: si requiere planta baja, el aula asignada debe estar en el piso 0; si requiere elevador, el aula en piso > 0 debe tener acceso por elevador.
7. BLOQUEOS Y RESERVAS: Revisa la lista de aulas bloqueadas y reservas de aulas para no ubicar clases en aulas y horarios en conflicto.

Para cada asignación, debes proporcionar una breve explicación técnica (en español) en el campo 'explanation' indicando por qué es la mejor aula para esa sesión (ej. "Aula 13 C asignada por capacidad de 60 adecuada para 47 alumnos y para mantener consistencia con el bloque del lunes").
Devuelve únicamente el objeto JSON solicitado sin bloques de markdown adicionales.
`.trim();

// Schema JSON esperado para la propuesta de asignación
export const GEMINI_PROPOSER_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    assignments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          schedule_id: { type: "string" },
          room_id: { type: ["string", "null"] },
          explanation: { type: "string" },
        },
        required: ["schedule_id", "room_id", "explanation"],
      },
    },
  },
  required: ["assignments"],
};

export type ProposedAssignment = {
  schedule_id: string;
  room_id: string | null;
  explanation: string;
};

export type GeminiProposerResult = {
  assignments: ProposedAssignment[];
};

/**
 * Llama a la API de Gemini para generar una propuesta de asignación de aulas basada en el payload del problema.
 */
export async function proposeAssignmentsWithGemini({
  payload,
  apiKey,
  model,
}: {
  payload: SolvePayload;
  apiKey: string;
  model: string;
}): Promise<GeminiProposerResult> {
  const normalizedModel = normalizeGeminiModelName(model);

  // Formatear el contexto del problema en texto legible para Gemini
  const promptParts = [
    "Por favor, genera una asignación óptima de aulas basándote en los siguientes datos escolares:",
    "",
    "--- AULAS DISPONIBLES (ROOMS) ---",
    payload.rooms
      .map(
        (r) =>
          `- ID: "${r.id}", Nombre: "${r.name}", Capacidad: ${r.capacity}, Edificio: "${r.building_id}", Piso: ${r.floor}, Tipo: "${r.room_type}", Tipos Compatibles: "${(r.compatible_room_types || []).join(", ")}", Características: "${(r.features || []).join(", ")}", Elevador: ${r.has_elevator_access ?? true}`
      )
      .join("\n"),
    "",
    "--- GRUPOS (GROUPS) ---",
    payload.groups
      .map(
        (g) =>
          `- ID: "${g.id}", Nombre: "${g.name}", Alumnos: ${g.size}, Tipo Requerido: "${g.required_room_type ?? "normal"}", Características Requeridas: "${(g.required_features || []).join(", ")}", Edificio Preferido: "${g.preferred_building_id ?? "cualquiera"}"`
      )
      .join("\n"),
    "",
    "--- HORARIOS POR ASIGNAR (SCHEDULES) - DEBES GENERAR ASIGNACIÓN PARA CADA UNO ---",
    payload.schedules
      .map((s) => {
        const g = payload.groups.find((group) => group.id === s.group_id);
        const tConstraints = (payload.teacher_constraints || []).concat(payload.constraints?.teacher_constraints || []);
        const tc = s.teacher_id ? tConstraints.find((c) => c.teacher_id === s.teacher_id) : null;
        const teacherReq = tc ? `RequierePlantaBaja: ${tc.requires_ground_floor ?? false}, RequiereElevador: ${tc.requires_elevator ?? false}, CaracterísticasProfesor: ${(tc.required_room_features || []).join(", ")}` : "Ninguna";
        return `- ID: "${s.id}", GrupoID: "${s.group_id}", NombreGrupo: "${g?.name ?? "Desconocido"}", Alumnos: ${s.expected_students ?? g?.size ?? 0}, TipoRequerido: "${s.required_room_type || g?.required_room_type || "normal"}", CaracterísticasRequeridas: "${(s.required_features || g?.required_features || []).join(", ")}", EdificioPreferido: "${g?.preferred_building_id || "cualquiera"}", Curso: "${s.course_name ?? "General"}", Día: ${s.day}, Horario: ${s.start_time} - ${s.end_time}, ProfesorID: "${s.teacher_id ?? "ninguno"}", RestriccionesProfesor: "${teacherReq}"`;
      })
      .join("\n"),
  ];

  // Agregar restricciones operativas de profesores si existen en el payload global
  const teacherConstraints = payload.teacher_constraints || payload.constraints?.teacher_constraints || [];
  if (teacherConstraints.length > 0) {
    promptParts.push(
      "",
      "--- RESTRICCIONES DE PROFESORES ---",
      teacherConstraints
        .map(
          (c) =>
            `- ProfesorID: "${c.teacher_id}", Planta baja: ${c.requires_ground_floor ?? false}, Elevador: ${c.requires_elevator ?? false}, Características requeridas: ${(c.required_room_features || []).join(", ") || "ninguna"}`
        )
        .join("\n")
    );
  }

  // Agregar bloqueos de aulas si existen
  const roomBlocks = payload.room_blocks || payload.constraints?.room_blocks || [];
  if (roomBlocks.length > 0) {
    promptParts.push(
      "",
      "--- AULAS BLOQUEADAS ---",
      roomBlocks
        .map(
          (b) =>
            `- AulaID: "${b.room_id}", Día: ${b.day}, Horario: ${b.start_time} - ${b.end_time}, Razón: "${b.reason ?? "Bloqueo operativo"}"`
        )
        .join("\n")
    );
  }

  // Agregar reservas si existen
  const roomReservations = payload.room_reservations || payload.constraints?.room_reservations || [];
  if (roomReservations.length > 0) {
    promptParts.push(
      "",
      "--- RESERVAS DE AULAS ---",
      roomReservations
        .map(
          (r) =>
            `- AulaID: "${r.room_id}", Día: ${r.day}, Horario: ${r.start_time} - ${r.end_time}, Reservado para Tipos: ${(r.reserved_for_room_types || []).join(", ") || "todos"}`
        )
        .join("\n")
    );
  }

  promptParts.push(
    "",
    "Genera y devuelve la propuesta de asignación para TODOS los schedule_id de la lista anterior únicamente en el esquema JSON solicitado."
  );

  const requestBody = {
    contents: [
      {
        role: "user",
        parts: [
          { text: GEMINI_PROPOSER_SYSTEM_PROMPT },
          { text: promptParts.join("\n") },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json",
      responseJsonSchema: GEMINI_PROPOSER_RESPONSE_SCHEMA,
    },
  };

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(normalizedModel)}:generateContent`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(requestBody),
    cache: "no-store",
  });

  const dataJson = await response.json();
  if (!response.ok) {
    const errorDetails = dataJson?.error?.message ?? "Error desconocido en la API de Gemini.";
    throw new Error(`Error de Gemini al proponer asignaciones: ${errorDetails}`);
  }

  // Parsea la respuesta estructurada de Gemini
  const candidates = dataJson.candidates || [];
  const firstCandidate = candidates[0] || {};
  const content = firstCandidate.content || {};
  const parts = content.parts || [];
  const firstPart = parts[0] || {};
  const text = (firstPart.text as string ?? "").trim();

  if (!text) {
    throw new Error("Gemini no regresó texto JSON para la propuesta.");
  }

  const cleanedText = text.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
  const parsedResult = JSON.parse(cleanedText) as GeminiProposerResult;

  if (!parsedResult.assignments || !Array.isArray(parsedResult.assignments)) {
    throw new Error("El JSON devuelto por Gemini no contiene el listado de asignaciones esperado.");
  }

  return parsedResult;
}
