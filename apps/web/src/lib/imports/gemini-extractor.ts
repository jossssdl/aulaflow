import { Buffer } from "node:buffer";

import { extractDocumentData } from "@/lib/gemini/document-extractor";
import { buildImportPayload, parseGroupNameParts, parseTimeRange } from "@/lib/imports/import-parser";
import type {
  GeminiExtractionResult,
  GeminiExtractedRow,
  GeminiWeekdaySchedule,
  ImportCatalogRoom,
  ImportEditableRow,
  ImportIssue,
  ImportParseResult,
  SpreadsheetImportContext,
} from "@/lib/imports/import-types";

const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday"] as const;
const MAX_IMPORT_FILE_SIZE_BYTES = 12 * 1024 * 1024;
const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

type AnalyzeDocumentInput = {
  fileName: string;
  mimeType: string;
  data: Buffer;
  apiKey: string;
  model?: string;
};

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
- Horarios: convierte "7:00 A 13:00", "7.00 a 13.00", "0700 A 1300" o "7:00/13:00" todos a start_time "07:00" y end_time "13:00". Horas sin minutos como "7 a 13" tambien son validas. Usa siempre formato HH:MM de 24 horas con ceros a la izquierda.
- Normaliza dias a monday, tuesday, wednesday, thursday, friday.
- Detecta maestro, profesor o docente asignado si aparece en el documento. Si no existe, usa null.
- Detecta observaciones como ingles, maestria, camara Gesell, computo, laboratorio o aulas especiales.
- Edificio: si el nombre del aula termina en una letra A, B o C (con o sin espacio antes), esa letra es el edificio. Ejemplos: "1 C"→C, "1C"→C, "10B"→B, "Aula 10 B"→B, "Camara Gesell C"→C. Si no hay letra de edificio usa null.
- Grupos: el nombre sigue el patron "PROGRAMA SEMESTRE TURNO" como "LAM 2 M" (M=manana, V=vespertino, D=dominical). El campo shift debe ser el codigo de una letra: M, V o D.
- Si hay duda, agrega issues en la fila.
- Gemini solo extrae y normaliza datos; no decidas reasignaciones de aula.
- Devuelve unicamente JSON valido con el schema indicado.
`.trim();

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
                teacher_name: { type: ["string", "null"] },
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
                "teacher_name",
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

export function validateImportFile(fileName: string, mimeType: string, size: number) {
  if (size <= 0) {
    throw new Error("El archivo esta vacio.");
  }

  if (size > MAX_IMPORT_FILE_SIZE_BYTES) {
    throw new Error("El archivo supera 12 MB. Usa un archivo mas pequeno o dividido.");
  }

  const normalized = normalizeMimeType(fileName, mimeType);
  if (!normalized) {
    throw new Error("Formato no soportado. Sube PDF, imagen, Excel .xlsx o CSV.");
  }

  return normalized;
}

export async function analyzeClassroomImportWithGemini({
  fileName,
  mimeType,
  data,
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
}: AnalyzeDocumentInput): Promise<GeminiExtractionResult> {
  const parsedJson = await extractDocumentData({
    fileName,
    mimeType,
    data,
    apiKey,
    model,
  });

  return validateGeminiExtractionJson(parsedJson);
}

export function normalizeGeminiModelName(value?: string | null) {
  const raw = (value ?? DEFAULT_GEMINI_MODEL).trim();
  if (!raw) {
    return DEFAULT_GEMINI_MODEL;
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

export function validateGeminiExtractionJson(value: unknown): GeminiExtractionResult {
  if (!isRecord(value)) {
    throw new Error("Gemini no regreso un objeto JSON valido.");
  }

  const detectedTables = Array.isArray(value.detected_tables)
    ? value.detected_tables.map((table) => normalizeDetectedTable(table)).filter(notNull)
    : [];

  return {
    document_type: asString(value.document_type) ?? "classroom_assignment_table",
    confidence: clampConfidence(value.confidence),
    detected_tables: detectedTables,
    global_issues: asStringArray(value.global_issues),
    normalization_notes: asStringArray(value.normalization_notes),
  };
}

export function geminiExtractionToImportParseResult({
  extraction,
  spreadsheetContext,
  institutionId,
  academicPeriodId,
  registeredRoomNames,
}: {
  extraction: GeminiExtractionResult;
  spreadsheetContext?: SpreadsheetImportContext | null;
  institutionId?: string;
  academicPeriodId?: string;
  registeredRoomNames?: string[];
}): ImportParseResult {
  const rows = spreadsheetContext?.editableRows.length
    ? spreadsheetContext.editableRows
    : geminiExtractionToEditableRows(extraction, {
        clearAssignedRooms: spreadsheetContext?.groupTableHasRoomAssignment === false,
        clearObservations: spreadsheetContext?.groupTableHasObservation === false,
      });
  const result = buildImportPayload({
    rows,
    catalogRooms: spreadsheetContext?.catalogRooms ?? [],
    teacherConstraints: [],
    buildingAccess: [],
    institutionId,
    academicPeriodId,
    registeredRoomNames,
  });

  const globalIssues: ImportIssue[] = extraction.global_issues.map((message, index) => ({
    code: "gemini_global_issue",
    severity: "warning",
    rowNumber: index + 1,
    message,
  }));

  if (!rows.length) {
    globalIssues.push({
      code: "no_valid_table",
      severity: "error",
      message: "No se pudo detectar una tabla valida. Sube un archivo mas claro o corrige los datos manualmente.",
    });
  }

  return {
    ...result,
    issues: [...globalIssues, ...result.issues],
  };
}

export function geminiExtractionToEditableRows(
  extraction: GeminiExtractionResult,
  options: { clearAssignedRooms?: boolean; clearObservations?: boolean } = {},
): ImportEditableRow[] {
  return extraction.detected_tables.flatMap((table, tableIndex) =>
    table.rows.map((row, rowIndex) => {
      const assignedRoom = options.clearAssignedRooms ? null : row.assigned_room;
      const observation = options.clearObservations ? "" : row.observation ?? "";

      return {
        id: stableId("gemini_row", `${tableIndex}-${rowIndex}-${row.group_name ?? ""}-${assignedRoom?.name ?? ""}`),
        rowNumber: rowIndex + 2,
        groupName: row.group_name ?? "",
        teacherName: row.teacher_name ?? null,
        programCode: row.program_code,
        semester: row.semester,
        shift: row.shift,
        totalStudents: row.student_count,
        roomName: assignedRoom?.name ?? "",
        building: assignedRoom?.building,
        roomCapacity: assignedRoom?.capacity ?? null,
        observation,
        specialRoomType: options.clearObservations ? null : row.special_room_type,
        rowConfidence: row.row_confidence,
        detectedIssues: row.issues,
        schedules: Object.fromEntries(
          DAY_KEYS.map((day) => [day, scheduleToText(row.weekly_schedule[day])]),
        ),
      };
    }),
  );
}

export function summarizeGeminiImport(extraction: GeminiExtractionResult, parseResult: ImportParseResult) {
  return {
    confidence: extraction.confidence,
    tables: extraction.detected_tables.length,
    rows: parseResult.rows.length,
    groups: parseResult.detected.groups,
    rooms: parseResult.detected.rooms,
    schedules: parseResult.detected.schedules,
    assignments: parseResult.detected.currentAssignments,
    issues: parseResult.issues.length,
    warnings: parseResult.issues.filter((issue) => issue.severity === "warning").length,
    errors: parseResult.issues.filter((issue) => issue.severity === "error").length,
    coverage: parseResult.coverage,
  };
}

export async function buildDocumentParts(fileName: string, mimeType: string, data: Buffer): Promise<GeminiPart[]> {
  if (mimeType === "text/csv") {
    const matrix = parseCsvMatrix(data.toString("utf8"));
    const context = spreadsheetMatrixToImportContext(matrix);
    const structuredText = context.editableRows.length || context.catalogRooms.length
      ? spreadsheetContextToPromptText(fileName, context)
      : data.toString("utf8");

    return [
      { text: GEMINI_IMPORT_SYSTEM_PROMPT },
      { text: `Archivo CSV: ${fileName}\n\n${structuredText}` },
    ];
  }

  if (mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    const { matrix, context } = await readBestXlsxMatrix(data);
    return [
      { text: GEMINI_IMPORT_SYSTEM_PROMPT },
      { text: spreadsheetContextToPromptText(fileName, context, matrix) },
    ];
  }

  return [
    { text: GEMINI_IMPORT_SYSTEM_PROMPT },
    {
      inlineData: {
        mimeType: mimeType,
        data: data.toString("base64"),
      },
    },
  ];
}

export async function extractSpreadsheetImportContext(
  fileName: string,
  mimeType: string,
  data: Buffer,
): Promise<SpreadsheetImportContext | null> {
  const normalizedMimeType = normalizeMimeType(fileName, mimeType);

  if (normalizedMimeType === "text/csv") {
    return spreadsheetMatrixToImportContext(parseCsvMatrix(data.toString("utf8")));
  }

  if (normalizedMimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    const { context } = await readBestXlsxMatrix(data);
    return context;
  }

  return null;
}

async function readBestXlsxMatrix(data: Buffer): Promise<{ matrix: unknown[][]; context: SpreadsheetImportContext }> {
  const { readSheet } = await import("read-excel-file/node");
  let bestMatrix: unknown[][] = [];
  let bestContext: SpreadsheetImportContext = spreadsheetMatrixToImportContext([]);
  let bestScore = -1;

  for (let sheetNum = 1; sheetNum <= 5; sheetNum++) {
    let matrix: unknown[][];
    try {
      matrix = await readSheet(data, sheetNum) as unknown[][];
    } catch {
      break;
    }
    const context = spreadsheetMatrixToImportContext(matrix);
    const score = context.editableRows.length * 3 + context.catalogRooms.length;
    if (score > bestScore) {
      bestScore = score;
      bestMatrix = matrix;
      bestContext = context;
    }
  }

  return { matrix: bestMatrix, context: bestContext };
}

export function spreadsheetMatrixToImportContext(matrix: unknown[][]): SpreadsheetImportContext {
  const rows = normalizeSpreadsheetMatrix(matrix);
  const groupHeader = findGroupHeader(rows);
  const specialRoomTypes = extractSpecialRoomTypes(rows);
  const catalogRooms = extractCatalogRooms(rows, groupHeader, specialRoomTypes);
  const editableRows = groupHeader ? extractGroupRows(rows, groupHeader) : [];
  const notes: string[] = [];

  if (editableRows.length) {
    notes.push(`Se detectaron ${editableRows.length} grupos desde la tabla de horarios.`);
  }
  if (catalogRooms.length) {
    notes.push(`Se detectaron ${catalogRooms.length} aulas desde catalogos separados.`);
  }
  if (groupHeader && !groupHeader.groupTableHasRoomAssignment) {
    notes.push("La tabla de grupos no trae columna de aula asignada; las aulas detectadas se trataron como catalogo, no como asignaciones actuales.");
  }

  return {
    editableRows,
    catalogRooms,
    groupTableHasRoomAssignment: groupHeader?.groupTableHasRoomAssignment ?? true,
    groupTableHasObservation: groupHeader?.observationIndex != null,
    groupTableHasTeacher: groupHeader?.teacherIndex != null,
    notes,
  };
}

type SpreadsheetGroupHeader = {
  rowIndex: number;
  groupIndex: number;
  totalIndex?: number;
  teacherIndex?: number;
  dayIndices: Partial<Record<(typeof DAY_KEYS)[number], number>>;
  roomIndex?: number;
  capacityIndex?: number;
  observationIndex?: number;
  groupTableHasRoomAssignment: boolean;
};

function spreadsheetContextToPromptText(
  fileName: string,
  context: SpreadsheetImportContext,
  fallbackMatrix?: unknown[][],
) {
  if (!context.editableRows.length && !context.catalogRooms.length) {
    return `Archivo Excel: ${fileName}\n\nTabla detectada en la primera hoja:\n${matrixToMarkdown(fallbackMatrix ?? [])}`;
  }

  const groupsTable = editableRowsToMarkdown(context.editableRows, context.groupTableHasRoomAssignment);
  const roomsTable = catalogRoomsToMarkdown(context.catalogRooms);

  return [
    `Archivo: ${fileName}`,
    "",
    "AulaFlow separo tablas paralelas antes de enviarlas a Gemini. No combines estas tablas por numero de fila.",
    "",
    "Tabla de grupos y horarios:",
    groupsTable || "Sin grupos detectados.",
    "",
    "Catalogo de aulas disponibles:",
    roomsTable || "Sin catalogo de aulas detectado.",
    "",
    "Notas de separacion:",
    ...context.notes.map((note) => `- ${note}`),
    "",
    "Regla critica: si una fila de grupo no tiene aula en la tabla de grupos, assigned_room debe ser null aunque exista un aula en otra tabla de la misma fila.",
  ].join("\n");
}

function normalizeSpreadsheetMatrix(matrix: unknown[][]) {
  const maxColumns = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  return matrix.map((row) =>
    Array.from({ length: maxColumns }, (_, index) => normalizeSpreadsheetCell(row[index])),
  );
}

function findGroupHeader(rows: string[][]): SpreadsheetGroupHeader | null {
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const groupIndex = row.findIndex(isGroupHeaderCell);
    const totalIndex = row.findIndex(isStudentTotalHeaderCell);
    const teacherIndex = row.findIndex(isTeacherHeaderCell);
    const dayIndices = Object.fromEntries(
      DAY_KEYS.flatMap((day) => {
        const index = row.findIndex((cell) => dayFromHeader(cell) === day);
        return index >= 0 ? [[day, index]] : [];
      }),
    ) as SpreadsheetGroupHeader["dayIndices"];

    if (groupIndex < 0 || Object.keys(dayIndices).length < 2) {
      continue;
    }

    const maxDayIndex = Math.max(...Object.values(dayIndices).filter(isNumber));
    const roomIndex = row.findIndex((cell, index) => index > maxDayIndex && isRoomHeaderCell(cell));
    const capacityIndex = row.findIndex((cell, index) => index > maxDayIndex && isCapacityHeaderCell(cell));
    const observationIndex = row.findIndex((cell, index) => index > maxDayIndex && isObservationHeaderCell(cell));
    const groupTableHasRoomAssignment = roomIndex >= 0 && roomIndex - maxDayIndex <= 1;

    return {
      rowIndex,
      groupIndex,
      totalIndex: totalIndex >= 0 ? totalIndex : undefined,
      teacherIndex: teacherIndex >= 0 ? teacherIndex : undefined,
      dayIndices,
      roomIndex: groupTableHasRoomAssignment ? roomIndex : undefined,
      capacityIndex: groupTableHasRoomAssignment ? capacityIndex : undefined,
      observationIndex: groupTableHasRoomAssignment ? observationIndex : undefined,
      groupTableHasRoomAssignment,
    };
  }

  return null;
}

function extractGroupRows(rows: string[][], header: SpreadsheetGroupHeader): ImportEditableRow[] {
  const editableRows: ImportEditableRow[] = [];
  let blankStreak = 0;

  for (let rowIndex = header.rowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const groupName = row[header.groupIndex] ?? "";
    const hasSchedule = DAY_KEYS.some((day) => parseTimeRange(row[header.dayIndices[day] ?? -1] ?? ""));

    if (!groupName && !hasSchedule) {
      blankStreak += 1;
      if (blankStreak >= 3) {
        break;
      }
      continue;
    }

    blankStreak = 0;
    if (!groupName || isLikelyHeader(groupName)) {
      continue;
    }

    const groupParts = parseGroupNameParts(groupName);
    const roomName = header.roomIndex != null ? normalizeDetectedRoomName(row[header.roomIndex]) : "";
    const observation = header.observationIndex != null ? row[header.observationIndex] ?? "" : "";

    editableRows.push({
      id: stableId("sheet_row", `${rowIndex + 1}-${groupName}`),
      rowNumber: rowIndex + 1,
      groupName,
      teacherName: header.teacherIndex != null ? row[header.teacherIndex] || null : null,
      programCode: groupParts.programCode,
      semester: groupParts.semester,
      shift: groupParts.shift,
      totalStudents: header.totalIndex != null ? parseIntegerCell(row[header.totalIndex]) : null,
      roomName,
      building: detectBuildingFromRoomName(roomName),
      roomCapacity: header.capacityIndex != null ? parseIntegerCell(row[header.capacityIndex]) : null,
      observation,
      specialRoomType: normalizeSpecialRoomTypeLabel(observation),
      rowConfidence: 0.95,
      detectedIssues: [],
      schedules: Object.fromEntries(
        DAY_KEYS.map((day) => [day, header.dayIndices[day] != null ? row[header.dayIndices[day]!] : ""]),
      ),
    });
  }

  return editableRows;
}

function extractCatalogRooms(
  rows: string[][],
  groupHeader: SpreadsheetGroupHeader | null,
  specialRoomTypes: Map<string, { name: string; type: string; rowNumber: number }>,
): ImportCatalogRoom[] {
  const roomMap = new Map<string, ImportCatalogRoom>();
  const catalogHeaders = findCatalogHeaders(rows, groupHeader);

  for (const header of catalogHeaders) {
    let blankStreak = 0;
    for (let rowIndex = header.rowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      const roomName = normalizeDetectedRoomName(row[header.roomIndex]);
      const capacity = parseIntegerCell(row[header.capacityIndex]);
      const observation = header.observationIndex != null ? row[header.observationIndex] : "";

      if (!roomName && !capacity && !observation) {
        blankStreak += 1;
        if (blankStreak >= 4) {
          break;
        }
        continue;
      }

      blankStreak = 0;
      if (!roomName || isLikelyHeader(roomName) || !looksLikeRoomName(roomName)) {
        continue;
      }

      const key = normalizeSpreadsheetKey(roomName);
      const special = specialRoomTypes.get(key);
      roomMap.set(key, {
        rowNumber: rowIndex + 1,
        name: roomName,
        building: detectBuildingFromRoomName(roomName),
        capacity,
        observation: observation || special?.type || "",
        specialRoomType: special?.type ?? normalizeSpecialRoomTypeLabel(observation),
      });
    }
  }

  for (const special of specialRoomTypes.values()) {
    const key = normalizeSpreadsheetKey(special.name);
    if (roomMap.has(key)) {
      continue;
    }
    roomMap.set(key, {
      rowNumber: special.rowNumber,
      name: special.name,
      building: detectBuildingFromRoomName(special.name),
      capacity: null,
      observation: special.type,
      specialRoomType: special.type,
    });
  }

  return Array.from(roomMap.values());
}

function findCatalogHeaders(rows: string[][], groupHeader: SpreadsheetGroupHeader | null) {
  const headers: Array<{
    rowIndex: number;
    roomIndex: number;
    capacityIndex: number;
    observationIndex?: number;
  }> = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      if (!isRoomHeaderCell(row[columnIndex])) {
        continue;
      }

      const isGroupAssignmentColumn =
        groupHeader?.rowIndex === rowIndex &&
        groupHeader.groupTableHasRoomAssignment &&
        groupHeader.roomIndex === columnIndex;

      if (isGroupAssignmentColumn) {
        continue;
      }

      const capacityIndex = findNearbyIndex(row, columnIndex, isCapacityHeaderCell);
      if (capacityIndex == null) {
        continue;
      }

      headers.push({
        rowIndex,
        roomIndex: columnIndex,
        capacityIndex,
        observationIndex: findNearbyIndex(row, columnIndex, isObservationHeaderCell),
      });
    }
  }

  return headers;
}

function extractSpecialRoomTypes(rows: string[][]) {
  const specialRoomTypes = new Map<string, { name: string; type: string; rowNumber: number }>();

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    for (let columnIndex = 0; columnIndex < row.length - 1; columnIndex += 1) {
      const roomName = parseRoomNameFromFreeText(row[columnIndex]);
      const specialRoomType = normalizeSpecialRoomTypeLabel(row[columnIndex + 1]);
      if (!roomName || !specialRoomType) {
        continue;
      }

      specialRoomTypes.set(normalizeSpreadsheetKey(roomName), {
        name: roomName,
        type: specialRoomType,
        rowNumber: rowIndex + 1,
      });
    }
  }

  return specialRoomTypes;
}

function editableRowsToMarkdown(rows: ImportEditableRow[], includeAssignmentColumns: boolean) {
  const includeTeacherColumn = rows.some((row) => Boolean(row.teacherName?.trim()));
  const headers = [
    "Grupo/Semestre",
    ...(includeTeacherColumn ? ["Maestro"] : []),
    "Total alumnos",
    "Lunes",
    "Martes",
    "Miercoles",
    "Jueves",
    "Viernes",
    ...(includeAssignmentColumns ? ["Aula", "Capacidad maxima", "Observacion"] : []),
  ];

  const body = rows.map((row) => [
    row.groupName,
    ...(includeTeacherColumn ? [row.teacherName ?? ""] : []),
    row.totalStudents ?? "",
    row.schedules.monday ?? "",
    row.schedules.tuesday ?? "",
    row.schedules.wednesday ?? "",
    row.schedules.thursday ?? "",
    row.schedules.friday ?? "",
    ...(includeAssignmentColumns ? [row.roomName, row.roomCapacity ?? "", row.observation] : []),
  ]);

  return matrixToMarkdown([headers, ...body]);
}

function catalogRoomsToMarkdown(rooms: ImportCatalogRoom[]) {
  const headers = ["Aula", "Capacidad maxima", "Edificio", "Observacion", "Tipo especial"];
  const body = rooms.map((room) => [
    room.name,
    room.capacity ?? "",
    room.building ?? "",
    room.observation ?? "",
    room.specialRoomType ?? "",
  ]);

  return matrixToMarkdown([headers, ...body]);
}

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

function parseGeminiJsonResponse(response: unknown) {
  if (!isRecord(response)) {
    throw new Error("Respuesta vacia de Gemini.");
  }

  const candidates = Array.isArray(response.candidates) ? response.candidates : [];
  const first = candidates.find(isRecord);
  const content = isRecord(first?.content) ? first.content : null;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const text = parts
    .filter(isRecord)
    .map((part) => asString(part.text) ?? "")
    .join("\n")
    .trim();

  if (!text) {
    throw new Error("Gemini no regreso texto JSON.");
  }

  return JSON.parse(stripJsonFences(text));
}

function normalizeDetectedTable(value: unknown) {
  if (!isRecord(value)) {
    return null;
  }

  return {
    table_name: asString(value.table_name),
    columns_detected: asStringArray(value.columns_detected),
    rows: Array.isArray(value.rows)
      ? value.rows.map((row) => normalizeExtractedRow(row)).filter(notNull)
      : [],
  };
}

function normalizeExtractedRow(value: unknown): GeminiExtractedRow | null {
  if (!isRecord(value)) {
    return null;
  }

  return {
    group_name: asString(value.group_name),
    teacher_name: asString(value.teacher_name),
    program_code: asString(value.program_code),
    semester: asInteger(value.semester),
    shift: asString(value.shift),
    student_count: asInteger(value.student_count),
    weekly_schedule: normalizeWeeklySchedule(value.weekly_schedule),
    assigned_room: normalizeAssignedRoom(value.assigned_room),
    observation: asString(value.observation),
    special_room_type: asString(value.special_room_type),
    row_confidence: clampConfidence(value.row_confidence),
    issues: asStringArray(value.issues),
  };
}

function normalizeWeeklySchedule(value: unknown): GeminiExtractedRow["weekly_schedule"] {
  const record = isRecord(value) ? value : {};
  return {
    monday: normalizeSchedule(record.monday),
    tuesday: normalizeSchedule(record.tuesday),
    wednesday: normalizeSchedule(record.wednesday),
    thursday: normalizeSchedule(record.thursday),
    friday: normalizeSchedule(record.friday),
  };
}

function normalizeSchedule(value: unknown): GeminiWeekdaySchedule | null {
  if (!isRecord(value)) {
    return null;
  }

  const rawValue = asString(value.raw_value);
  const startTime = normalizeTime(asString(value.start_time));
  const endTime = normalizeTime(asString(value.end_time));
  const parsedRaw = rawValue ? parseTimeRange(rawValue) : null;

  return {
    start_time: startTime ?? parsedRaw?.startTime ?? null,
    end_time: endTime ?? parsedRaw?.endTime ?? null,
    raw_value: rawValue,
  };
}

function normalizeAssignedRoom(value: unknown): GeminiExtractedRow["assigned_room"] {
  if (!isRecord(value)) {
    return null;
  }

  return {
    name: asString(value.name),
    building: asString(value.building),
    capacity: asInteger(value.capacity),
  };
}

function scheduleToText(schedule: GeminiWeekdaySchedule | null) {
  if (!schedule) {
    return "";
  }

  if (schedule.raw_value) {
    return schedule.raw_value;
  }

  if (schedule.start_time && schedule.end_time) {
    return `${schedule.start_time} A ${schedule.end_time}`;
  }

  return "";
}

function normalizeMimeType(fileName: string, mimeType: string) {
  const extension = fileName.split(".").pop()?.toLowerCase();
  const cleanMime = mimeType.toLowerCase();

  if (cleanMime === "application/pdf" || extension === "pdf") return "application/pdf";
  if (cleanMime === "text/csv" || extension === "csv") return "text/csv";
  if (cleanMime === "image/jpeg" || extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (cleanMime === "image/png" || extension === "png") return "image/png";
  if (cleanMime === "image/webp" || extension === "webp") return "image/webp";
  if (
    cleanMime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    extension === "xlsx"
  ) {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }

  return null;
}

function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === '"' && inQuotes && next === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") {
        index += 1;
      }
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }

  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function normalizeSpreadsheetCell(value: unknown) {
  return String(value ?? "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeSpreadsheetKey(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isGroupHeaderCell(value: string) {
  const key = normalizeSpreadsheetKey(value);
  return (
    key.includes("grupo") ||
    key.includes("semestre") ||
    key.includes("semes tre") ||
    key.includes("carrera") ||
    key.includes("materia") ||
    key.includes("asignatura")
  );
}

function isStudentTotalHeaderCell(value: string) {
  const key = normalizeSpreadsheetKey(value);
  return (
    (key.includes("total") && (key.includes("alumno") || key.includes("estudiante"))) ||
    (key.includes("no") && key.includes("alumno")) ||
    key === "alumnos" ||
    key === "estudiantes" ||
    key === "no alumnos" ||
    key === "numero alumnos" ||
    key === "inscritos"
  );
}

function isTeacherHeaderCell(value: string) {
  const key = normalizeSpreadsheetKey(value);
  return (
    key.includes("maestro") ||
    key.includes("profesor") ||
    key.includes("docente") ||
    key === "teacher" ||
    key === "facilitador" ||
    key === "instructor"
  );
}

function isRoomHeaderCell(value: string) {
  const key = normalizeSpreadsheetKey(value);
  return (
    key === "aula" ||
    key === "salon" ||
    key === "salon aula" ||
    key === "aula asignada" ||
    key === "salon asignado" ||
    key === "room" ||
    key.startsWith("aula ")
  );
}

function isCapacityHeaderCell(value: string) {
  return normalizeSpreadsheetKey(value).includes("capacidad");
}

function isObservationHeaderCell(value: string) {
  const key = normalizeSpreadsheetKey(value);
  return key.includes("observacion") || key.includes("nota");
}

function dayFromHeader(value: string): (typeof DAY_KEYS)[number] | null {
  const key = normalizeSpreadsheetKey(value);
  if (key.includes("lunes") || key === "monday") return "monday";
  if (key.includes("martes") || key === "tuesday") return "tuesday";
  if (key.includes("miercoles") || key === "wednesday") return "wednesday";
  if (key.includes("jueves") || key === "thursday") return "thursday";
  if (key.includes("viernes") || key === "friday") return "friday";
  return null;
}

function findNearbyIndex(
  row: string[],
  startIndex: number,
  predicate: (value: string) => boolean,
) {
  const maxIndex = Math.min(row.length - 1, startIndex + 4);
  for (let index = startIndex + 1; index <= maxIndex; index += 1) {
    if (predicate(row[index])) {
      return index;
    }
  }
  return undefined;
}

function parseIntegerCell(value: string) {
  const parsed = Number.parseInt(String(value ?? "").replace(/[^0-9]/g, ""), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeDetectedRoomName(value: string) {
  return value.replace(/^aula\s+/i, "").replace(/\s+/g, " ").trim();
}

function parseRoomNameFromFreeText(value: string) {
  const normalized = normalizeDetectedRoomName(value);
  if (!normalized || isRoomHeaderCell(normalized)) {
    return null;
  }
  return looksLikeRoomName(normalized) ? normalized : null;
}

function normalizeSpecialRoomTypeLabel(value: string | null | undefined) {
  const key = normalizeSpreadsheetKey(value ?? "");
  if (!key) return null;
  if (key.includes("ingles") || key.includes("idioma") || key.includes("bilingue")) return "ingles";
  if (key.includes("maestria") || key.includes("posgrado") || key.includes("postgrado")) return "maestria";
  if (key.includes("gesell")) return "camara_gesell";
  if (
    key.includes("computo") ||
    key.includes("laboratorio") ||
    key.includes("informatica") ||
    key === "lab" ||
    key.startsWith("lab ")
  ) return "computo";
  if (key.includes("auditorio") || key.includes("sala magna")) return "auditorio";
  return null;
}

function detectBuildingFromRoomName(roomName: string) {
  const normalized = normalizeDetectedRoomName(roomName).toUpperCase();
  // Standard: "1 C", "Aula 10 B" — letter surrounded by word boundaries
  const boundaryMatch = normalized.match(/\b([ABC])\b/u);
  if (boundaryMatch) return boundaryMatch[1];
  // Compact: "1C", "10B" — letter directly after a digit
  const compactMatch = normalized.match(/\d([ABC])(?:\b|$)/u);
  return compactMatch?.[1] ?? null;
}

function looksLikeRoomName(value: string) {
  const key = normalizeSpreadsheetKey(value);
  if (!key || key.includes("capacidad") || key.includes("observacion") || key.includes("total")) {
    return false;
  }
  // Exclude group-name patterns: "LAM 2 M", "DER 7 V"
  if (/^[a-z]{2,}\s+\d{1,2}\s+[mvd]$/i.test(key)) {
    return false;
  }
  return (
    /\b\d{1,3}\s*[abc]\b/i.test(key) ||
    key.includes("camara") ||
    key.includes("auditorio") ||
    key.includes("laboratorio") ||
    key.includes("computo") ||
    /\baula\s+\d/i.test(key) ||
    /\blab\s+\d/i.test(key) ||
    /\bsala\s+[a-z0-9]/i.test(key)
  );
}

function isLikelyHeader(value: string) {
  return (
    isGroupHeaderCell(value) ||
    isStudentTotalHeaderCell(value) ||
    isTeacherHeaderCell(value) ||
    isRoomHeaderCell(value) ||
    isCapacityHeaderCell(value) ||
    isObservationHeaderCell(value) ||
    Boolean(dayFromHeader(value))
  );
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function matrixToMarkdown(matrix: unknown[][]) {
  const safeRows = matrix
    .filter((row) => row.some((cell) => String(cell ?? "").trim()))
    .map((row) => row.map((cell) => String(cell ?? "").trim()));
  if (!safeRows.length) {
    return "";
  }

  const [headers, ...rows] = safeRows;
  const headerLine = `| ${headers.join(" | ")} |`;
  const divider = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${headers.map((_, index) => row[index] ?? "").join(" | ")} |`);
  return [headerLine, divider, ...body].join("\n");
}

function stripJsonFences(value: string) {
  return value
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
}

function extractGeminiError(value: unknown) {
  if (isRecord(value) && isRecord(value.error) && typeof value.error.message === "string") {
    return value.error.message;
  }
  return "Gemini no pudo analizar el documento.";
}

function normalizeTime(value: string | null) {
  if (!value) return null;
  // parseTimeRange handles dots, 4-digit codes, slashes, etc.
  const parsed = parseTimeRange(`${value} A 23:59`);
  if (parsed) return parsed.startTime;
  // Fallback: simple patterns "7", "7:00", "7.00", "0700"
  const match = value.match(/^(\d{1,2})[:.h]?(\d{2})?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? "00");
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function asString(value: unknown) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asStringArray(value: unknown) {
  return Array.isArray(value)
    ? value.map((item) => asString(item)).filter((item): item is string => Boolean(item))
    : [];
}

function asInteger(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number.parseInt(value.replace(/[^0-9]/g, ""), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampConfidence(value: unknown) {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return 0;
  }
  return Math.max(0, Math.min(1, numeric));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function notNull<T>(value: T | null): value is T {
  return value !== null;
}

function stableId(prefix: string, seed: string) {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return `${prefix}_${hash.toString(16)}`;
}
