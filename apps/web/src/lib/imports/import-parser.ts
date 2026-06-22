import type {
  CurrentAssignment,
  DayOfWeek,
  Group,
  Room,
  ScheduleBlock,
  SolvePayload,
  Teacher,
} from "@aulas/shared";

import type {
  AssignmentEditStatus,
  ImportBuildingAccess,
  ImportCatalogRoom,
  ImportColumnKey,
  ImportColumnMapping,
  ImportCoverage,
  ImportEditableRow,
  ImportIssue,
  ImportParseResult,
  ImportTeacherConstraint,
  RawImportRow,
} from "@/lib/imports/import-types";

const DAY_COLUMNS: Array<{ key: ImportColumnKey; day: DayOfWeek; label: string }> = [
  { key: "monday", day: "monday", label: "Lunes" },
  { key: "tuesday", day: "tuesday", label: "Martes" },
  { key: "wednesday", day: "wednesday", label: "Miercoles" },
  { key: "thursday", day: "thursday", label: "Jueves" },
  { key: "friday", day: "friday", label: "Viernes" },
];

const DEFAULT_INSTITUTION_ID = "00000000-0000-0000-0000-000000000001";
const DEFAULT_ACADEMIC_PERIOD_ID = "21000000-0000-0000-0000-000000000001";
const TEACHER_PARKING_BUILDING_ID = "teacher_parking";

export function parseCsvText(text: string): RawImportRow[] {
  const matrix = parseCsvMatrix(text);
  return matrixToRawRows(matrix);
}

export function matrixToRawRows(matrix: unknown[][]): RawImportRow[] {
  const [headerRow, ...dataRows] = matrix;
  const headers = (headerRow ?? []).map((value, index) =>
    normalizeCell(value) || `Columna ${index + 1}`,
  );

  return dataRows
    .map((row, index) => ({
      rowNumber: index + 2,
      values: Object.fromEntries(
        headers.map((header, cellIndex) => [header, normalizeCell(row[cellIndex])]),
      ),
    }))
    .filter((row) => Object.values(row.values).some(Boolean));
}

export function getHeaders(rows: RawImportRow[]) {
  return rows[0] ? Object.keys(rows[0].values) : [];
}

export function detectColumnMapping(headers: string[]): ImportColumnMapping {
  return {
    groupName: findHeader(headers, ["grupo semestre", "grupo", "semestre"]),
    teacherName: findHeader(headers, ["maestro", "profesor", "docente", "teacher"]),
    totalStudents: findHeader(headers, ["total alumnos", "alumnos", "total"]),
    monday: findHeader(headers, ["lunes"]),
    tuesday: findHeader(headers, ["martes"]),
    wednesday: findHeader(headers, ["miercoles", "miércoles"]),
    thursday: findHeader(headers, ["jueves"]),
    friday: findHeader(headers, ["viernes"]),
    roomName: findHeader(headers, ["aula", "salon", "salón"]),
    roomCapacity: findHeader(headers, ["capacidad maxima", "capacidad máxima", "capacidad"]),
    observation: findHeader(headers, ["observacion", "observación", "nota"]),
  };
}

export function parseImportedRows({
  rows,
  mapping,
  institutionId = DEFAULT_INSTITUTION_ID,
  academicPeriodId = DEFAULT_ACADEMIC_PERIOD_ID,
  registeredRoomNames = [],
}: {
  rows: RawImportRow[];
  mapping: ImportColumnMapping;
  institutionId?: string;
  academicPeriodId?: string;
  registeredRoomNames?: string[];
}): ImportParseResult {
  const editableRows = rows.map((row) => toEditableRow(row, mapping));
  return buildImportPayload({
    rows: editableRows,
    institutionId,
    academicPeriodId,
    registeredRoomNames,
  });
}

export function buildImportPayload({
  rows,
  catalogRooms = [],
  teacherConstraints = [],
  buildingAccess = [],
  institutionId = DEFAULT_INSTITUTION_ID,
  academicPeriodId = DEFAULT_ACADEMIC_PERIOD_ID,
  registeredRoomNames = [],
}: {
  rows: ImportEditableRow[];
  catalogRooms?: ImportCatalogRoom[];
  teacherConstraints?: ImportTeacherConstraint[];
  buildingAccess?: ImportBuildingAccess[];
  institutionId?: string;
  academicPeriodId?: string;
  registeredRoomNames?: string[];
}): ImportParseResult {
  const issues: ImportIssue[] = [];
  const groups: Group[] = [];
  const roomsByName = new Map<string, Room>();
  const schedules: ScheduleBlock[] = [];
  const currentAssignments: CurrentAssignment[] = [];
  const registered = new Set(registeredRoomNames.map(normalizeKey));
  const hasCatalogRooms = catalogRooms.some((room) => room.name.trim());
  const resolvedTeacherConstraints = resolveTeacherConstraints(rows, teacherConstraints);
  const resolvedBuildingAccess = resolveBuildingAccess(rows, catalogRooms, buildingAccess);
  const solverTeacherConstraints = resolvedTeacherConstraints.map((constraint) => ({
    teacher_id: constraint.teacherId,
    requires_ground_floor: constraint.requiresGroundFloor,
    requires_elevator: constraint.requiresElevator,
    avoid_long_transfers: constraint.avoidLongTransfers,
    max_transfer_distance_meters: constraint.maxTransferDistanceMeters,
    required_room_features: constraint.requiredRoomFeatures,
  }));
  const solverBuildingDistances = resolvedBuildingAccess
    .filter((item) => item.distanceFromTeacherParkingMeters != null)
    .map((item) => ({
      from_building_id: TEACHER_PARKING_BUILDING_ID,
      to_building_id: item.buildingId,
      distance_meters: item.distanceFromTeacherParkingMeters ?? 0,
    }));
  const teachers: Teacher[] = resolvedTeacherConstraints
    .filter((constraint) => constraint.teacherName.trim())
    .map((constraint) => ({
      id: constraint.teacherId,
      institution_id: institutionId,
      display_name: constraint.teacherName,
      code: normalizeTeacherCode(constraint.teacherName),
      is_active: true,
    }));

  for (const room of catalogRooms) {
    const normalizedRoomName = normalizeRoomName(room.name);
    if (!normalizedRoomName) {
      continue;
    }

    const roomType = normalizeRoomType(room.specialRoomType) ?? inferRoomType(normalizedRoomName, room.observation ?? "");
    const roomId = stableId("room", normalizeKey(normalizedRoomName));
    const capacity = room.capacity && room.capacity > 0 ? room.capacity : 1;

    if (!room.capacity || room.capacity <= 0) {
      issues.push({
        code: "missing_catalog_room_capacity",
        severity: "warning",
        rowNumber: room.rowNumber,
        field: "roomCapacity",
        message: `${normalizedRoomName} esta en el catalogo de aulas, pero no tiene capacidad valida.`,
      });
    }

    roomsByName.set(normalizeKey(normalizedRoomName), {
      id: room.id ?? roomId,
      institution_id: institutionId,
      name: normalizedRoomName,
      capacity,
      building_id: inferBuildingId(normalizedRoomName, room.building),
      floor: 0,
      room_type: roomType,
      compatible_room_types: [roomType],
      features: inferRoomFeatures(normalizedRoomName, room.observation ?? ""),
      has_elevator_access: true,
      is_active: true,
      is_reservable: true,
      reserved_for_room_types: roomType === "normal" ? [] : [roomType],
    });
  }

  for (const row of rows) {
    const normalizedRowRoomName = normalizeRoomName(row.roomName);
    const catalogRoom = normalizedRowRoomName
      ? roomsByName.get(normalizeKey(normalizedRowRoomName))
      : undefined;
    const effectiveRoomCapacity = row.roomCapacity ?? catalogRoom?.capacity ?? null;

    if (!row.groupName.trim()) {
      issues.push({
        code: "missing_group",
        severity: "error",
        rowNumber: row.rowNumber,
        field: "groupName",
        message: "La fila no tiene nombre de grupo.",
      });
    }

    if (!row.totalStudents || row.totalStudents <= 0) {
      issues.push({
        code: "missing_students",
        severity: "error",
        rowNumber: row.rowNumber,
        field: "totalStudents",
        message: "La fila no tiene total de alumnos valido.",
      });
    }

    if (!normalizedRowRoomName && !hasCatalogRooms) {
      issues.push({
        code: "missing_room",
        severity: "error",
        rowNumber: row.rowNumber,
        field: "roomName",
        message: "La fila no tiene aula asignada.",
      });
    }

    if (normalizedRowRoomName && (!effectiveRoomCapacity || effectiveRoomCapacity <= 0)) {
      issues.push({
        code: "missing_capacity",
        severity: "error",
        rowNumber: row.rowNumber,
        field: "roomCapacity",
        message: "La fila no tiene capacidad maxima valida.",
      });
    }

    if (normalizedRowRoomName && registered.size > 0 && !registered.has(normalizeKey(normalizedRowRoomName))) {
      issues.push({
        code: "unknown_room",
        severity: "warning",
        rowNumber: row.rowNumber,
        field: "room",
        message: `${normalizedRowRoomName} no existe en el catalogo actual; se creara como aula nueva al aprobar.`,
      });
    }

    if (row.totalStudents && effectiveRoomCapacity && row.totalStudents > effectiveRoomCapacity) {
      issues.push({
        code: "insufficient_capacity",
        severity: "warning",
        rowNumber: row.rowNumber,
        field: "roomCapacity",
        message: `${row.groupName} tiene ${row.totalStudents} alumnos, pero ${normalizedRowRoomName} tiene capacidad ${effectiveRoomCapacity}.`,
      });
    }

    for (const detectedIssue of row.detectedIssues ?? []) {
      if (!detectedIssue.trim()) {
        continue;
      }
      issues.push({
        code: "gemini_row_issue",
        severity: "warning",
        rowNumber: row.rowNumber,
        message: detectedIssue,
      });
    }

    if (typeof row.rowConfidence === "number" && row.rowConfidence > 0 && row.rowConfidence < 0.65) {
      issues.push({
        code: "low_row_confidence",
        severity: "warning",
        rowNumber: row.rowNumber,
        message: `La fila ${row.rowNumber} tiene confianza baja (${Math.round(row.rowConfidence * 100)}%).`,
      });
    }

    const groupId = stableId("group", row.id);
    const groupParts = parseGroupNameParts(row.groupName);
    const roomType = normalizeRoomType(row.specialRoomType) ?? inferRoomType(normalizedRowRoomName, row.observation);
    const teacherId = row.teacherName ? teacherIdFromName(row.teacherName) : null;
    groups.push({
      id: groupId,
      institution_id: institutionId,
      academic_period_id: academicPeriodId,
      name: row.groupName || `Grupo fila ${row.rowNumber}`,
      size: row.totalStudents || 1,
      program_id: row.programCode ?? groupParts.programCode,
      semester: row.semester ?? groupParts.semester,
      shift: normalizeShift(row.shift ?? groupParts.shift) ?? inferShift(row.schedules),
      required_room_type: roomType,
      required_features: inferRequiredFeatures(normalizedRowRoomName, row.observation),
    });

    const roomId = stableId("room", normalizeKey(normalizedRowRoomName || `room-row-${row.rowNumber}`));
    if (normalizedRowRoomName && !roomsByName.has(normalizeKey(normalizedRowRoomName))) {
      roomsByName.set(normalizeKey(normalizedRowRoomName), {
        id: roomId,
        institution_id: institutionId,
        name: normalizedRowRoomName,
        capacity: effectiveRoomCapacity || 1,
        building_id: inferBuildingId(normalizedRowRoomName, row.building),
        floor: 0,
        room_type: roomType,
        compatible_room_types: [roomType],
        features: inferRoomFeatures(normalizedRowRoomName, row.observation),
        has_elevator_access: true,
        is_active: true,
        is_reservable: true,
        reserved_for_room_types: roomType === "normal" ? [] : [roomType],
      });
    }

    for (const day of DAY_COLUMNS) {
      const value = row.schedules[day.day];
      if (!value) {
        continue;
      }

      const parsedTime = parseTimeRange(value);
      if (!parsedTime) {
        issues.push({
          code: "invalid_schedule_time",
          severity: "error",
          rowNumber: row.rowNumber,
          field: day.day,
          message: `El horario "${value}" de ${day.label} no tiene formato valido.`,
        });
        continue;
      }

      const scheduleId = stableId("schedule", `${row.id}-${day.day}`);
      schedules.push({
        id: scheduleId,
        institution_id: institutionId,
        academic_period_id: academicPeriodId,
        group_id: groupId,
        day: day.day,
        start_time: parsedTime.startTime,
        end_time: parsedTime.endTime,
        teacher_id: teacherId,
        expected_students: row.totalStudents || undefined,
        required_room_type: roomType,
        required_features: inferRequiredFeatures(normalizedRowRoomName, row.observation),
      });
      if (normalizedRowRoomName) {
        currentAssignments.push({
          institution_id: institutionId,
          schedule_id: scheduleId,
          group_id: groupId,
          room_id: roomId,
          status: "imported",
        });
      }
    }
  }

  const payload: SolvePayload = {
    institution_id: institutionId,
    academic_period_id: academicPeriodId,
    groups,
    rooms: Array.from(roomsByName.values()),
    teachers,
    schedules,
    current_assignments: currentAssignments,
    rules: [
      { code: "room_time_conflict", rule_type: "mandatory", severity: "hard" },
      { code: "group_time_conflict", rule_type: "mandatory", severity: "hard" },
      { code: "capacity_required", rule_type: "mandatory", severity: "hard" },
      { code: "room_blocked", rule_type: "mandatory", severity: "hard" },
      { code: "reservation_mismatch", rule_type: "mandatory", severity: "hard" },
    ],
    teacher_constraints: solverTeacherConstraints,
    room_blocks: [],
    building_distances: solverBuildingDistances,
    constraints: {
      capacity_waste_warning_ratio: 0.45,
      large_room_waste_ratio: 0.72,
      default_max_transfer_distance_meters: 350,
    },
  };

  return {
    rows,
    issues,
    payload,
    catalogRooms,
    teacherConstraints: resolvedTeacherConstraints,
    buildingAccess: resolvedBuildingAccess,
    coverage: summarizeImportCoverage({
      rows,
      catalogRooms,
      teacherConstraints: resolvedTeacherConstraints,
      buildingAccess: resolvedBuildingAccess,
    }),
    detected: {
      groups: groups.length,
      rooms: payload.rooms.length,
      schedules: schedules.length,
      currentAssignments: currentAssignments.length,
    },
  };
}

export function parseTimeRange(value: string) {
  const cleaned = normalizeCell(value)
    // Normalize dot-based times: "7.00" → "7:00"
    .replace(/(\d{1,2})\.(\d{2})/g, "$1:$2")
    .replace(/\s+/g, " ")
    // Normalize separators between the two times (slash, a/A, dashes)
    .replace(/\s*(\/|a|-|–|—)\s*/iu, " A ")
    // Normalize compact 4-digit times now that separator is expanded: "0700" → "07:00"
    .replace(/\b([01]\d|2[0-3])([0-5]\d)\b/g, "$1:$2")
    // Handle space-only between two times: "7:00 13:00" → "7:00 A 13:00"
    .replace(/^(\d{1,2}:\d{2})\s+(\d{1,2}:\d{2})$/, "$1 A $2");
  const match = cleaned.match(/^(\d{1,2})(?::(\d{2}))?\s*A\s*(\d{1,2})(?::(\d{2}))?$/i);

  if (!match) {
    return null;
  }

  const startHour = Number(match[1]);
  const startMinute = Number(match[2] ?? "00");
  const endHour = Number(match[3]);
  const endMinute = Number(match[4] ?? "00");

  if (
    startHour > 23 ||
    endHour > 23 ||
    startMinute > 59 ||
    endMinute > 59 ||
    startHour * 60 + startMinute >= endHour * 60 + endMinute
  ) {
    return null;
  }

  return {
    startTime: `${String(startHour).padStart(2, "0")}:${String(startMinute).padStart(2, "0")}`,
    endTime: `${String(endHour).padStart(2, "0")}:${String(endMinute).padStart(2, "0")}`,
  };
}

export function parseGroupNameParts(value: string) {
  const normalized = normalizeCell(value).toUpperCase();
  const match = normalized.match(/^([A-ZÁÉÍÓÚÑ]{2,})\s+(\d{1,2})(?:\s+([MVD]))?\b/u);

  return {
    programCode: match?.[1] ?? null,
    semester: match?.[2] ? Number.parseInt(match[2], 10) : null,
    shift: match?.[3] ?? null,
  };
}

export function detectBuildingFromRoomName(roomName: string) {
  const normalized = normalizeCell(roomName).toUpperCase();
  const match = normalized.match(/\b([ABC])\b/u);
  return match?.[1] ?? null;
}

export function validateAssignmentEdit({
  payload,
  scheduleId,
  roomId,
}: {
  payload: SolvePayload;
  scheduleId: string;
  roomId: string;
}): AssignmentEditStatus {
  const schedule = payload.schedules.find((item) => item.id === scheduleId);
  const group = payload.groups.find((item) => item.id === schedule?.group_id);

  if (!roomId) {
    return {
      ok: true,
      messages: ["Sin aula asignada."],
    };
  }

  if (!schedule || !group) {
    return {
      ok: false,
      messages: ["No se encontro horario o grupo."],
    };
  }

  const room = payload.rooms.find((item) => item.id === roomId);
  if (!room) {
    return {
      ok: false,
      messages: ["Aula no encontrada."],
    };
  }

  const messages: string[] = [];
  const warnings: string[] = [];

  const size = schedule.expected_students ?? group.size;
  if (room.capacity < size) {
    messages.push(`${room.name} tiene capacidad ${room.capacity}; el grupo tiene ${size}.`);
  }

  const requiredType = schedule.required_room_type ?? group.required_room_type;
  if (room.is_active === false || room.is_reservable === false) {
    messages.push(`${room.name} no esta disponible para asignaciones.`);
  }

  if (requiredType) {
    const compatibleTypes = new Set([room.room_type, ...(room.compatible_room_types ?? [])]);
    if (!compatibleTypes.has(requiredType)) {
      messages.push(`${room.name} es tipo ${room.room_type}; el grupo requiere ${requiredType}.`);
    }
  }

  const requiredFeatures = new Set([
    ...(group.required_features ?? []),
    ...(schedule.required_features ?? []),
  ]);
  const roomFeatures = new Set(room.features ?? []);
  const missingFeatures = Array.from(requiredFeatures).filter((feature) => !roomFeatures.has(feature));
  if (missingFeatures.length) {
    messages.push(`${room.name} no tiene: ${missingFeatures.join(", ")}.`);
  }

  if (room.reserved_for_room_types?.length && !room.reserved_for_room_types.includes(requiredType ?? "")) {
    messages.push(`${room.name} esta reservada para ${room.reserved_for_room_types.join(", ")}.`);
  }

  const teacherConstraint = schedule.teacher_id
    ? (payload.teacher_constraints ?? [])
        .concat(payload.constraints?.teacher_constraints ?? [])
        .find((constraint) => constraint.teacher_id === schedule.teacher_id)
    : undefined;
  if (teacherConstraint) {
    if (teacherConstraint.requires_ground_floor && room.floor > 0) {
      messages.push(`${room.name} esta en piso ${room.floor}; el profesor requiere planta baja.`);
    }
    if (teacherConstraint.requires_elevator && room.floor > 0 && !room.has_elevator_access) {
      messages.push(`${room.name} no tiene acceso por elevador para el profesor asignado.`);
    }
    const missingTeacherFeatures = (teacherConstraint.required_room_features ?? []).filter(
      (feature) => !roomFeatures.has(feature),
    );
    if (missingTeacherFeatures.length) {
      messages.push(`${room.name} no cumple el requisito operativo del profesor: ${missingTeacherFeatures.join(", ")}.`);
    }

    if (teacherConstraint.avoid_long_transfers) {
      const distance = distanceBetween(
        TEACHER_PARKING_BUILDING_ID,
        room.building_id,
        (payload.building_distances ?? []).concat(payload.constraints?.building_distances ?? []),
      );
      const maxDistance = teacherConstraint.max_transfer_distance_meters
        ?? payload.constraints?.default_max_transfer_distance_meters
        ?? 350;
      if (distance != null && distance > maxDistance) {
        warnings.push(`${room.name} queda a ${distance}m del estacionamiento de maestros; limite operativo ${maxDistance}m.`);
      }
    }
  }

  const blocked = payload.room_blocks?.find(
    (block) =>
      block.room_id === roomId &&
      block.is_active !== false &&
      (block.academic_period_id == null ||
        block.academic_period_id === payload.academic_period_id ||
        block.academic_period_id === schedule.academic_period_id) &&
      block.day === schedule.day &&
      toMinutes(block.start_time) < toMinutes(schedule.end_time) &&
      toMinutes(schedule.start_time) < toMinutes(block.end_time),
  );
  if (blocked) {
    messages.push(`${room.name} esta bloqueada${blocked.reason ? ` por ${blocked.reason}` : ""}.`);
  }

  const roomConflict = payload.current_assignments?.some((assignment) => {
    if (assignment.schedule_id === scheduleId || assignment.room_id !== roomId) {
      return false;
    }
    const other = payload.schedules.find((item) => item.id === assignment.schedule_id);
    return Boolean(other && overlaps(schedule, other));
  });

  if (roomConflict) {
    messages.push(`${room.name} ya esta ocupada en ese horario.`);
  }

  return {
    ok: messages.length === 0,
    messages: messages.length ? messages : ["Cambio disponible para guardar."],
    warnings,
  };
}

export function updateCurrentAssignment(
  payload: SolvePayload,
  scheduleId: string,
  roomId: string,
): SolvePayload {
  const schedule = payload.schedules.find((item) => item.id === scheduleId);
  if (!schedule) {
    return payload;
  }

  const nextAssignments = [...(payload.current_assignments ?? [])];
  const index = nextAssignments.findIndex((item) => item.schedule_id === scheduleId);

  if (!roomId) {
    if (index >= 0) {
      nextAssignments.splice(index, 1);
    }

    return {
      ...payload,
      current_assignments: nextAssignments,
    };
  }

  const assignment: CurrentAssignment = {
    institution_id: payload.institution_id,
    schedule_id: scheduleId,
    group_id: schedule.group_id,
    room_id: roomId,
    status: "manual",
  };

  if (index >= 0) {
    nextAssignments[index] = { ...nextAssignments[index], ...assignment };
  } else {
    nextAssignments.push(assignment);
  }

  return {
    ...payload,
    current_assignments: nextAssignments,
  };
}

function toEditableRow(row: RawImportRow, mapping: ImportColumnMapping): ImportEditableRow {
  return {
    id: stableId("row", `${row.rowNumber}-${JSON.stringify(row.values)}`),
    rowNumber: row.rowNumber,
    groupName: getMappedValue(row, mapping.groupName),
    teacherName: getMappedValue(row, mapping.teacherName) || null,
    totalStudents: parseInteger(getMappedValue(row, mapping.totalStudents)),
    roomName: getMappedValue(row, mapping.roomName),
    roomCapacity: parseInteger(getMappedValue(row, mapping.roomCapacity)),
    observation: getMappedValue(row, mapping.observation),
    schedules: Object.fromEntries(
      DAY_COLUMNS.map((day) => [day.day, getMappedValue(row, mapping[day.key])]),
    ),
  };
}

export function summarizeImportCoverage({
  rows,
  catalogRooms = [],
  teacherConstraints = [],
  buildingAccess = [],
}: {
  rows: ImportEditableRow[];
  catalogRooms?: ImportCatalogRoom[];
  teacherConstraints?: ImportTeacherConstraint[];
  buildingAccess?: ImportBuildingAccess[];
}): ImportCoverage {
  const roomsFromRows = rows.some((row) => Boolean(row.roomName.trim()));
  const roomsFromCatalog = catalogRooms.some((room) => Boolean(room.name.trim()));

  return {
    groups: rows.some((row) => Boolean(row.groupName.trim())),
    studentCounts: rows.some((row) => typeof row.totalStudents === "number" && row.totalStudents > 0),
    schedules: rows.some((row) => Object.values(row.schedules).some(Boolean)),
    rooms: roomsFromRows || roomsFromCatalog,
    roomCapacities:
      rows.some((row) => typeof row.roomCapacity === "number" && row.roomCapacity > 0) ||
      catalogRooms.some((room) => typeof room.capacity === "number" && room.capacity > 0),
    observations:
      rows.some((row) => Boolean(row.observation.trim())) ||
      catalogRooms.some((room) => Boolean((room.observation ?? "").trim() || room.specialRoomType)),
    teachers: rows.some((row) => Boolean(row.teacherName?.trim())),
    teacherConstraints: teacherConstraints.some(hasEnabledTeacherConstraint),
    buildingDistances: buildingAccess.some((item) => item.distanceFromTeacherParkingMeters != null),
  };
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

function getMappedValue(row: RawImportRow, header?: string) {
  return header ? normalizeCell(row.values[header]) : "";
}

function findHeader(headers: string[], candidates: string[]) {
  const normalizedCandidates = candidates.map(normalizeKey);
  return headers.find((header) => normalizedCandidates.includes(normalizeKey(header)));
}

function normalizeCell(value: unknown) {
  return String(value ?? "").trim();
}

function normalizeKey(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parseInteger(value: string) {
  const parsed = Number.parseInt(value.replace(/[^0-9]/g, ""), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeRoomName(value: string) {
  return normalizeCell(value)
    .replace(/^aula\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function inferRoomType(roomName: string, observation: string) {
  const value = normalizeKey(`${roomName} ${observation}`);
  if (value.includes("ingles")) return "ingles";
  if (value.includes("maestria")) return "maestria";
  if (value.includes("gesell")) return "camara_gesell";
  if (value.includes("computo") || value.includes("laboratorio")) return "computo";
  return "normal";
}

function normalizeRoomType(value?: string | null) {
  if (!value) return null;
  const key = normalizeKey(value);
  if (key.includes("ingles")) return "ingles";
  if (key.includes("maestria")) return "maestria";
  if (key.includes("gesell")) return "camara_gesell";
  if (key.includes("computo") || key.includes("laboratorio")) return "computo";
  if (key.includes("auditorio")) return "auditorio";
  if (key.includes("normal")) return "normal";
  return key || null;
}

function inferRoomFeatures(roomName: string, observation: string) {
  const value = normalizeKey(`${roomName} ${observation}`);
  const features = new Set<string>(["proyector"]);
  if (value.includes("ingles")) features.add("audio");
  if (value.includes("gesell")) {
    features.add("camara");
    features.add("audio");
  }
  if (value.includes("computo")) features.add("computadoras");
  return Array.from(features);
}

function inferRequiredFeatures(roomName: string, observation: string) {
  const type = inferRoomType(roomName, observation);
  if (type === "ingles") return ["audio"];
  if (type === "camara_gesell") return ["camara"];
  if (type === "computo") return ["computadoras"];
  return [];
}

function inferBuildingId(roomName: string, detectedBuilding?: string | null) {
  const building = normalizeKey(detectedBuilding ?? detectBuildingFromRoomName(roomName) ?? roomName);
  if (/\ba\b/.test(building)) return "building_a";
  if (/\bb\b/.test(building)) return "building_b";
  if (/\bc\b/.test(building)) return "building_c";
  return "building_imported";
}

function resolveTeacherConstraints(
  rows: ImportEditableRow[],
  currentConstraints: ImportTeacherConstraint[],
): ImportTeacherConstraint[] {
  const constraintsById = new Map(
    currentConstraints
      .filter((constraint) => constraint.teacherName.trim() || constraint.teacherId.trim())
      .map((constraint) => [
        constraint.teacherId || teacherIdFromName(constraint.teacherName),
        normalizeTeacherConstraint(constraint),
      ]),
  );

  for (const row of rows) {
    const teacherName = row.teacherName?.trim();
    if (!teacherName) {
      continue;
    }

    const teacherId = teacherIdFromName(teacherName);
    if (!constraintsById.has(teacherId)) {
      constraintsById.set(teacherId, {
        teacherId,
        teacherName,
        requiresGroundFloor: false,
        requiresElevator: false,
        avoidLongTransfers: false,
        maxTransferDistanceMeters: null,
        requiredRoomFeatures: [],
      });
    }
  }

  return Array.from(constraintsById.values()).sort((left, right) =>
    left.teacherName.localeCompare(right.teacherName, "es"),
  );
}

function normalizeTeacherConstraint(constraint: ImportTeacherConstraint): ImportTeacherConstraint {
  const teacherName = constraint.teacherName.trim();
  const teacherId = teacherName ? teacherIdFromName(teacherName) : constraint.teacherId || teacherIdFromName(teacherName);

  return {
    teacherId,
    teacherName,
    requiresGroundFloor: Boolean(constraint.requiresGroundFloor),
    requiresElevator: Boolean(constraint.requiresElevator),
    avoidLongTransfers: Boolean(constraint.avoidLongTransfers),
    maxTransferDistanceMeters:
      typeof constraint.maxTransferDistanceMeters === "number" && constraint.maxTransferDistanceMeters > 0
        ? constraint.maxTransferDistanceMeters
        : null,
    requiredRoomFeatures: (constraint.requiredRoomFeatures ?? []).map(normalizeKey).filter(Boolean),
  };
}

function resolveBuildingAccess(
  rows: ImportEditableRow[],
  catalogRooms: ImportCatalogRoom[],
  currentAccess: ImportBuildingAccess[],
): ImportBuildingAccess[] {
  const accessById = new Map<string, ImportBuildingAccess>();
  for (const item of defaultBuildingAccess()) {
    accessById.set(item.buildingId, item);
  }

  for (const item of currentAccess) {
    const buildingId = normalizeBuildingId(item.buildingId, item.buildingName);
    accessById.set(buildingId, {
      buildingId,
      buildingName: item.buildingName || labelBuilding(buildingId),
      distanceFromTeacherParkingMeters:
        typeof item.distanceFromTeacherParkingMeters === "number" &&
        item.distanceFromTeacherParkingMeters >= 0
          ? item.distanceFromTeacherParkingMeters
          : null,
    });
  }

  const detectedBuildings = [
    ...rows.map((row) => inferBuildingId(row.roomName, row.building)),
    ...catalogRooms.map((room) => inferBuildingId(room.name, room.building)),
  ];
  for (const buildingId of detectedBuildings) {
    if (!accessById.has(buildingId)) {
      accessById.set(buildingId, {
        buildingId,
        buildingName: labelBuilding(buildingId),
        distanceFromTeacherParkingMeters: null,
      });
    }
  }

  return Array.from(accessById.values()).sort((left, right) =>
    left.buildingName.localeCompare(right.buildingName, "es"),
  );
}

function defaultBuildingAccess(): ImportBuildingAccess[] {
  return ["building_a", "building_b", "building_c"].map((buildingId) => ({
    buildingId,
    buildingName: labelBuilding(buildingId),
    distanceFromTeacherParkingMeters: null,
  }));
}

function normalizeBuildingId(buildingId: string, buildingName?: string | null) {
  if (buildingId.startsWith("building_")) {
    return buildingId;
  }
  return inferBuildingId(buildingName ?? buildingId);
}

function labelBuilding(buildingId: string) {
  const suffix = buildingId.replace(/^building_/i, "").toUpperCase();
  if (suffix === "A" || suffix === "B" || suffix === "C") {
    return `Edificio ${suffix}`;
  }
  if (buildingId === "building_imported") {
    return "Edificio detectado";
  }
  return buildingId.replace(/_/g, " ");
}

function teacherIdFromName(value: string) {
  return stableId("teacher", normalizeKey(value));
}

function normalizeTeacherCode(value: string) {
  return normalizeKey(value).replace(/\s+/g, "_").toUpperCase() || null;
}

function hasEnabledTeacherConstraint(constraint: ImportTeacherConstraint) {
  return Boolean(
      constraint.requiresGroundFloor ||
      constraint.requiresElevator ||
      constraint.avoidLongTransfers ||
      (constraint.requiredRoomFeatures ?? []).length ||
      constraint.maxTransferDistanceMeters,
  );
}

function distanceBetween(
  fromBuildingId: string,
  toBuildingId: string,
  distances: Array<{ from_building_id: string; to_building_id: string; distance_meters: number }>,
) {
  if (fromBuildingId === toBuildingId) {
    return 0;
  }

  const matches = distances
    .filter(
      (distance) =>
        (distance.from_building_id === fromBuildingId && distance.to_building_id === toBuildingId) ||
        (distance.from_building_id === toBuildingId && distance.to_building_id === fromBuildingId),
    )
    .map((distance) => distance.distance_meters);

  return matches.length ? Math.min(...matches) : null;
}

function inferShift(schedules: Partial<Record<DayOfWeek, string>>) {
  const ranges = Object.values(schedules).filter(Boolean);
  const first = ranges.map((value) => parseTimeRange(value ?? "")).find(Boolean);
  if (!first) return "mixed";
  return Number(first.startTime.slice(0, 2)) >= 13 ? "evening" : "morning";
}

function normalizeShift(value?: string | null) {
  if (!value) return null;
  const key = normalizeKey(value);
  if (key === "m" || key.includes("matutino") || key.includes("morning")) return "morning";
  if (key === "v" || key.includes("vespertino") || key.includes("evening")) return "evening";
  if (key === "d" || key.includes("domingo") || key.includes("dominical")) return "mixed";
  return value;
}

function stableId(prefix: string, seed: string) {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return `${prefix}_${hash.toString(16)}`;
}

function overlaps(left: ScheduleBlock, right: ScheduleBlock) {
  return (
    left.day === right.day &&
    toMinutes(left.start_time) < toMinutes(right.end_time) &&
    toMinutes(right.start_time) < toMinutes(left.end_time)
  );
}

function toMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}
