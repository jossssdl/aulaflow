import type {
  BuildingDistance,
  CurrentAssignment,
  DayOfWeek,
  SolvePayload,
  TeacherOperationalConstraint,
} from "@aulas/shared";

export type ImportColumnKey =
  | "groupName"
  | "teacherName"
  | "totalStudents"
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "roomName"
  | "roomCapacity"
  | "observation";

export type ImportColumnMapping = Partial<Record<ImportColumnKey, string>>;

export type RawImportRow = {
  rowNumber: number;
  values: Record<string, string>;
};

export type GeminiWeekdaySchedule = {
  start_time: string | null;
  end_time: string | null;
  raw_value: string | null;
};

export type GeminiExtractedRow = {
  group_name: string | null;
  teacher_name?: string | null;
  program_code: string | null;
  semester: number | null;
  shift: "M" | "V" | "D" | string | null;
  student_count: number | null;
  weekly_schedule: {
    monday: GeminiWeekdaySchedule | null;
    tuesday: GeminiWeekdaySchedule | null;
    wednesday: GeminiWeekdaySchedule | null;
    thursday: GeminiWeekdaySchedule | null;
    friday: GeminiWeekdaySchedule | null;
  };
  assigned_room: {
    name: string | null;
    building: string | null;
    capacity: number | null;
  } | null;
  observation: string | null;
  special_room_type: string | null;
  row_confidence: number;
  issues: string[];
};

export type GeminiDetectedTable = {
  table_name: string | null;
  columns_detected: string[];
  rows: GeminiExtractedRow[];
};

export type GeminiExtractionResult = {
  document_type: "classroom_assignment_table" | string;
  confidence: number;
  detected_tables: GeminiDetectedTable[];
  global_issues: string[];
  normalization_notes: string[];
};

export type ImportIssueSeverity = "error" | "warning";

export type ImportIssue = {
  code: string;
  severity: ImportIssueSeverity;
  rowNumber?: number;
  field?: ImportColumnKey | DayOfWeek | "room";
  message: string;
};

export type ImportEditableRow = {
  id: string;
  rowNumber: number;
  groupName: string;
  teacherName?: string | null;
  programCode?: string | null;
  semester?: number | null;
  shift?: string | null;
  totalStudents: number | null;
  roomName: string;
  building?: string | null;
  roomCapacity: number | null;
  observation: string;
  specialRoomType?: string | null;
  rowConfidence?: number | null;
  detectedIssues?: string[];
  schedules: Partial<Record<DayOfWeek, string>>;
};

export type ImportCatalogRoom = {
  id?: string;
  rowNumber?: number;
  name: string;
  building?: string | null;
  capacity: number | null;
  observation?: string | null;
  specialRoomType?: string | null;
};

export type ImportTeacherConstraint = {
  teacherId: string;
  teacherName: string;
  requiresGroundFloor: boolean;
  requiresElevator: boolean;
  avoidLongTransfers: boolean;
  maxTransferDistanceMeters: number | null;
  requiredRoomFeatures: string[];
};

export type ImportBuildingAccess = {
  buildingId: string;
  buildingName: string;
  distanceFromTeacherParkingMeters: number | null;
};

export type ImportCoverage = {
  groups: boolean;
  studentCounts: boolean;
  schedules: boolean;
  rooms: boolean;
  roomCapacities: boolean;
  observations: boolean;
  teachers: boolean;
  teacherConstraints: boolean;
  buildingDistances: boolean;
};

export type SpreadsheetImportContext = {
  editableRows: ImportEditableRow[];
  catalogRooms: ImportCatalogRoom[];
  groupTableHasRoomAssignment: boolean;
  groupTableHasObservation: boolean;
  groupTableHasTeacher: boolean;
  notes: string[];
};

export type ImportParseResult = {
  rows: ImportEditableRow[];
  issues: ImportIssue[];
  payload: SolvePayload;
  catalogRooms?: ImportCatalogRoom[];
  teacherConstraints: ImportTeacherConstraint[];
  buildingAccess: ImportBuildingAccess[];
  coverage: ImportCoverage;
  detected: {
    groups: number;
    rooms: number;
    schedules: number;
    currentAssignments: number;
  };
};

export type ImportSession = {
  id: string;
  fileName: string;
  createdAt: string;
  source?: "gemini" | "legacy_mapping";
  headers: string[];
  rawRows: RawImportRow[];
  mapping: ImportColumnMapping;
  catalogRooms?: ImportCatalogRoom[];
  teacherConstraints?: ImportTeacherConstraint[];
  buildingAccess?: ImportBuildingAccess[];
  coverage?: ImportCoverage;
  editableRows: ImportEditableRow[];
  issues: ImportIssue[];
  payload: SolvePayload;
  extraction?: GeminiExtractionResult;
  confidence?: number;
  globalIssues?: string[];
  normalizationNotes?: string[];
  approvedAt?: string;
  approvalPersisted?: boolean;
  approvalPersistError?: string;
  solverRunId?: string;
  solverPersisted?: boolean;
  solverPersistError?: string;
  finalApprovedAt?: string;
  finalApprovalRunId?: string;
  finalPersisted?: boolean;
  finalPersistError?: string;
  solverResponse?: unknown;
};

export type AssignmentEditStatus = {
  ok: boolean;
  messages: string[];
  warnings?: string[];
};

export type CurrentAssignmentWithRoomName = CurrentAssignment & {
  roomName?: string;
};

export type SharedTeacherOperationalConstraint = TeacherOperationalConstraint;
export type SharedBuildingDistance = BuildingDistance;
