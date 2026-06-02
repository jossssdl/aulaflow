import { describe, expect, it } from "vitest";

import {
  buildImportPayload,
  detectBuildingFromRoomName,
  detectColumnMapping,
  parseCsvText,
  parseGroupNameParts,
  parseImportedRows,
  parseTimeRange,
} from "@/lib/imports/import-parser";
import {
  geminiExtractionToImportParseResult,
  normalizeGeminiModelName,
  spreadsheetMatrixToImportContext,
  validateGeminiExtractionJson,
} from "@/lib/imports/gemini-extractor";

describe("import parser", () => {
  it("parsea horarios en formato textual", () => {
    expect(parseTimeRange("7:00 A 13:00")).toEqual({
      startTime: "07:00",
      endTime: "13:00",
    });
    expect(parseTimeRange("13:00 A 19:00")).toEqual({
      startTime: "13:00",
      endTime: "19:00",
    });
    expect(parseTimeRange("13:00 A 13:00")).toBeNull();
  });

  it("detecta celdas vacias sin generar horario", () => {
    const rows = parseCsvText("Grupo/Semestre,Total alumnos,Lunes,Martes,Aula,Capacidad máxima\nLAM 2 M,47,7:00 A 13:00,,Aula 3 C,60");
    const mapping = detectColumnMapping(Object.keys(rows[0].values));
    const result = parseImportedRows({ rows, mapping });

    expect(result.payload.schedules).toHaveLength(1);
    expect(result.payload.schedules[0].day).toBe("monday");
  });

  it("detecta aula insuficiente", () => {
    const result = buildImportPayload({
      rows: [
        {
          id: "row-1",
          rowNumber: 2,
          groupName: "LAM 2 M",
          totalStudents: 47,
          roomName: "Aula 1 C",
          roomCapacity: 40,
          observation: "",
          schedules: { monday: "7:00 A 13:00" },
        },
      ],
    });

    expect(result.issues.some((issue) => issue.code === "insufficient_capacity")).toBe(true);
  });

  it("detecta aula no registrada", () => {
    const result = buildImportPayload({
      registeredRoomNames: ["Aula 1 C"],
      rows: [
        {
          id: "row-1",
          rowNumber: 2,
          groupName: "LAM 2 M",
          totalStudents: 30,
          roomName: "Aula Nueva",
          roomCapacity: 40,
          observation: "",
          schedules: { monday: "7:00 A 13:00" },
        },
      ],
    });

    expect(result.issues.some((issue) => issue.code === "unknown_room")).toBe(true);
  });

  it("genera relacion grupo horario maestro y restricciones operativas", () => {
    const result = buildImportPayload({
      rows: [
        {
          id: "row-1",
          rowNumber: 2,
          groupName: "LAM 2 M",
          teacherName: "Ana Lopez",
          totalStudents: 47,
          roomName: "Aula 3 C",
          roomCapacity: 60,
          observation: "",
          schedules: { monday: "7:00 A 13:00" },
        },
      ],
      teacherConstraints: [
        {
          teacherId: "",
          teacherName: "Ana Lopez",
          requiresGroundFloor: true,
          requiresElevator: false,
          avoidLongTransfers: true,
          maxTransferDistanceMeters: 250,
          requiredRoomFeatures: ["audio"],
        },
      ],
      buildingAccess: [
        {
          buildingId: "building_c",
          buildingName: "Edificio C",
          distanceFromTeacherParkingMeters: 420,
        },
      ],
    });

    expect(result.payload.schedules[0].teacher_id).toBeTruthy();
    expect(result.payload.teacher_constraints?.[0].requires_ground_floor).toBe(true);
    expect(result.payload.teacher_constraints?.[0].max_transfer_distance_meters).toBe(250);
    expect(result.payload.building_distances?.[0]).toMatchObject({
      from_building_id: "teacher_parking",
      to_building_id: "building_c",
      distance_meters: 420,
    });
    expect(result.coverage.teachers).toBe(true);
    expect(result.coverage.teacherConstraints).toBe(true);
    expect(result.coverage.buildingDistances).toBe(true);
  });

  it("genera payload valido para el solver", () => {
    const result = buildImportPayload({
      rows: [
        {
          id: "row-1",
          rowNumber: 2,
          groupName: "Ingles 1 M",
          totalStudents: 32,
          roomName: "Aula Ingles A",
          roomCapacity: 40,
          observation: "Reservada para inglés",
          schedules: { friday: "9:00 A 13:00" },
        },
      ],
    });

    expect(result.payload.groups).toHaveLength(1);
    expect(result.payload.rooms[0].reserved_for_room_types).toEqual(["ingles"]);
    expect(result.payload.current_assignments).toHaveLength(1);
  });

  it("detecta programa, semestre y turno desde el nombre del grupo", () => {
    expect(parseGroupNameParts("LAM 2 M")).toEqual({
      programCode: "LAM",
      semester: 2,
      shift: "M",
    });
    expect(parseGroupNameParts("DER 7 V").shift).toBe("V");
    expect(parseGroupNameParts("ARQ 3 D").shift).toBe("D");
  });

  it("detecta edificio desde el aula", () => {
    expect(detectBuildingFromRoomName("1 C")).toBe("C");
    expect(detectBuildingFromRoomName("Aula 10 B")).toBe("B");
  });

  it("valida JSON de Gemini y lo convierte a payload del solver", () => {
    const extraction = validateGeminiExtractionJson({
      document_type: "classroom_assignment_table",
      confidence: 0.86,
      detected_tables: [
        {
          table_name: "Asignacion de aulas",
          columns_detected: ["Grupo/Semestre", "Total alumnos", "Lunes", "Aula"],
          rows: [
            {
              group_name: "LAM 2 M",
              program_code: "LAM",
              semester: 2,
              shift: "M",
              student_count: 47,
              weekly_schedule: {
                monday: {
                  start_time: "07:00",
                  end_time: "13:00",
                  raw_value: "7:00 A 13:00",
                },
                tuesday: null,
                wednesday: null,
                thursday: null,
                friday: null,
              },
              assigned_room: {
                name: "1 C",
                building: "C",
                capacity: 40,
              },
              observation: "",
              special_room_type: null,
              row_confidence: 0.82,
              issues: [],
            },
          ],
        },
      ],
      global_issues: [],
      normalization_notes: ["Horario normalizado."],
    });

    const result = geminiExtractionToImportParseResult({ extraction });

    expect(result.payload.groups[0].name).toBe("LAM 2 M");
    expect(result.payload.groups[0].shift).toBe("morning");
    expect(result.payload.rooms[0].building_id).toBe("building_c");
    expect(result.payload.schedules[0].start_time).toBe("07:00");
    expect(result.payload.current_assignments).toHaveLength(1);
  });

  it("marca error cuando Gemini no detecta una tabla valida", () => {
    const extraction = validateGeminiExtractionJson({
      document_type: "classroom_assignment_table",
      confidence: 0.2,
      detected_tables: [],
      global_issues: ["No se identificaron columnas escolares."],
      normalization_notes: [],
    });

    const result = geminiExtractionToImportParseResult({ extraction });

    expect(result.rows).toHaveLength(0);
    expect(result.issues.some((issue) => issue.code === "no_valid_table")).toBe(true);
  });

  it("normaliza nombres de modelos Gemini escritos en formato humano", () => {
    expect(normalizeGeminiModelName("3.1 flash lite")).toBe("gemini-3.1-flash-lite");
    expect(normalizeGeminiModelName("models/gemini-2.5-flash-lite")).toBe("gemini-2.5-flash-lite");
  });

  it("separa grupos, catalogo de aulas y reservas especiales en hojas con tablas paralelas", () => {
    const context = spreadsheetMatrixToImportContext([
      [],
      [
        "GRUPO/SEMESTRE",
        "TOTAL ALUMNOS",
        "LUNES",
        "MARTES",
        "MIERCOLES",
        "JUEVES",
        "VIERNES",
        "",
        "Aula",
        "Capacidad maxima",
        "Observacion",
        "",
        "",
        "Aula 5 C",
        "Maestria",
      ],
      ["LAM 2 M", 47, "7:00 A 13:00", "7:00 A 13:00", "7:00 A 11:00", "7:00 A 13:00", "7:00 A 11:00", "", "1 C", 40, ""],
      ["LCN 2 M", 43, "7:00 A 13:00", "9:00 A 13:00", "7:00 A 13:00", "7:00 A 13:00", "7:00 A 13:00", "", "6 C", 60, ""],
      ["", "", "", "", "", "", "", "", "10 B", 60, "", "", "", "Aula 10 B", "Ingles"],
    ]);
    const result = buildImportPayload({
      rows: context.editableRows,
      catalogRooms: context.catalogRooms,
    });
    const room6c = result.payload.rooms.find((room) => room.name === "6 C");
    const room5c = result.payload.rooms.find((room) => room.name === "5 C");

    expect(context.groupTableHasRoomAssignment).toBe(false);
    expect(context.editableRows[0].roomName).toBe("");
    expect(result.payload.current_assignments).toHaveLength(0);
    expect(result.payload.rooms.map((room) => room.name)).toEqual(expect.arrayContaining(["1 C", "6 C", "5 C", "10 B"]));
    expect(room6c?.room_type).toBe("normal");
    expect(room6c?.reserved_for_room_types).toEqual([]);
    expect(room5c?.room_type).toBe("maestria");
    expect(result.issues.some((issue) => issue.code === "missing_room")).toBe(false);
  });

  it("corrige la salida de Gemini cuando un Excel separado no trae aula asignada por grupo", () => {
    const context = spreadsheetMatrixToImportContext([
      [],
      ["GRUPO/SEMESTRE", "TOTAL ALUMNOS", "LUNES", "MARTES", "MIERCOLES", "JUEVES", "VIERNES", "", "Aula", "Capacidad maxima"],
      ["LAM 2 M", 47, "7:00 A 13:00", "7:00 A 13:00", "", "", "", "", "6 C", 60],
    ]);
    const extraction = validateGeminiExtractionJson({
      document_type: "classroom_assignment_table",
      confidence: 0.9,
      detected_tables: [
        {
          table_name: "Tabla mezclada",
          columns_detected: [],
          rows: [
            {
              group_name: "LAM 2 M",
              program_code: "LAM",
              semester: 2,
              shift: "M",
              student_count: 47,
              weekly_schedule: {
                monday: { start_time: "07:00", end_time: "13:00", raw_value: "7:00 A 13:00" },
                tuesday: null,
                wednesday: null,
                thursday: null,
                friday: null,
              },
              assigned_room: { name: "6 C", building: "C", capacity: 60 },
              observation: "Maestria",
              special_room_type: "maestria",
              row_confidence: 0.9,
              issues: [],
            },
          ],
        },
      ],
      global_issues: [],
      normalization_notes: [],
    });

    const result = geminiExtractionToImportParseResult({ extraction, spreadsheetContext: context });

    expect(result.rows[0].groupName).toBe("LAM 2 M");
    expect(result.rows[0].roomName).toBe("");
    expect(result.payload.rooms[0].name).toBe("6 C");
    expect(result.payload.rooms[0].room_type).toBe("normal");
    expect(result.payload.current_assignments).toHaveLength(0);
  });

  it("detecta columna de maestro en hojas de calculo", () => {
    const context = spreadsheetMatrixToImportContext([
      ["GRUPO/SEMESTRE", "MAESTRO", "TOTAL ALUMNOS", "LUNES", "MARTES", "MIERCOLES", "JUEVES", "VIERNES"],
      ["LAM 2 M", "Ana Lopez", 47, "7:00 A 13:00", "", "", "", ""],
    ]);
    const result = buildImportPayload({
      rows: context.editableRows,
    });

    expect(context.groupTableHasTeacher).toBe(true);
    expect(context.editableRows[0].teacherName).toBe("Ana Lopez");
    expect(result.payload.schedules[0].teacher_id).toBeTruthy();
  });
});
