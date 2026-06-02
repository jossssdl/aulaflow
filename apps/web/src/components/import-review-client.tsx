"use client";

import type {
  Assignment,
  Conflict,
  CurrentAssignment,
  DayOfWeek,
  Group,
  Room,
  ScheduleBlock,
  SolveResponse,
  SolverWarning,
} from "@aulas/shared";
import { dayLabels } from "@aulas/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  Play,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  buildImportPayload,
  summarizeImportCoverage,
  updateCurrentAssignment,
  validateAssignmentEdit,
} from "@/lib/imports/import-parser";
import { loadImportSession, saveImportSession } from "@/lib/imports/import-storage";
import type {
  AssignmentEditStatus,
  ImportBuildingAccess,
  ImportCatalogRoom,
  ImportCoverage,
  ImportEditableRow,
  ImportSession,
  ImportTeacherConstraint,
} from "@/lib/imports/import-types";
import { cn } from "@/lib/utils";
import { validateAssignments } from "@/lib/assignment/validator";

type SolverRunResponse = {
  response: SolveResponse;
  persisted: boolean;
  runId: string;
  persistError?: string;
};

type ApproveImportResponse = {
  success: boolean;
  persisted?: boolean;
  runId?: string;
  message?: string;
  error?: string;
  detail?: string;
  persistError?: string;
};

type FinalizeResponse = {
  success: boolean;
  persisted: boolean;
  runId: string;
  approvedAt: string;
  error?: string;
  detail?: string;
  persistError?: string;
};

type FinalStatus = "correct" | "warning" | "conflict" | "unassigned";

type AssignmentReviewRow = {
  schedule: ScheduleBlock;
  group?: Group;
  currentAssignment?: CurrentAssignment;
  currentRoom?: Room;
  suggestedAssignment?: Assignment;
  suggestedRoom?: Room;
  finalRoom?: Room;
  validation: AssignmentEditStatus;
  conflicts: Conflict[];
  warnings: SolverWarning[];
  explanation: string;
  status: FinalStatus;
};

const editableDays: DayOfWeek[] = ["monday", "tuesday", "wednesday", "thursday", "friday"];

export function ImportReviewClient() {
  const params = useParams<{ id: string }>();
  const [session, setSession] = useState<ImportSession | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      const loadedSession = loadImportSession(params.id);
      setSession(loadedSession ? normalizeOperationalSession(loadedSession) : null);
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [params.id]);

  const errorCount = session?.issues.filter((issue) => issue.severity === "error").length ?? 0;
  const warningCount = session?.issues.filter((issue) => issue.severity === "warning").length ?? 0;
  const solverResponse = session?.solverResponse as SolveResponse | undefined;

  const roomOptions = useMemo(
    () => session?.payload.rooms ?? [],
    [session?.payload.rooms],
  );

  const reviewRows = useMemo(
    () => (session ? buildAssignmentReviewRows(session, solverResponse) : []),
    [session, solverResponse],
  );
  const coverage = session
    ? session.coverage ??
      summarizeImportCoverage({
        rows: session.editableRows,
        catalogRooms: session.catalogRooms ?? [],
        teacherConstraints: session.teacherConstraints ?? [],
        buildingAccess: session.buildingAccess ?? [],
      })
    : null;
  const blockingFinalIssues = reviewRows.filter((row) => row.status === "conflict" || row.status === "unassigned");
  const unassignedRows = reviewRows.filter((row) => row.status === "unassigned");

  function persistSession(nextSession: ImportSession) {
    saveImportSession(nextSession);
    setSession(nextSession);
  }

  function refreshSession(
    nextRows: ImportEditableRow[],
    nextCatalogRooms = session?.catalogRooms ?? [],
    nextTeacherConstraints = session?.teacherConstraints ?? [],
    nextBuildingAccess = session?.buildingAccess ?? [],
  ) {
    if (!session) {
      return;
    }

    const result = buildImportPayload({
      rows: nextRows,
      catalogRooms: nextCatalogRooms,
      teacherConstraints: nextTeacherConstraints,
      buildingAccess: nextBuildingAccess,
      registeredRoomNames: ["Aula 1 C", "Aula 3 C", "Aula 10 B"],
    });
    persistSession({
      ...session,
      editableRows: nextRows,
      issues: result.issues,
      payload: result.payload,
      catalogRooms: result.catalogRooms,
      teacherConstraints: result.teacherConstraints,
      buildingAccess: result.buildingAccess,
      coverage: result.coverage,
      solverResponse: undefined,
      solverRunId: undefined,
      solverPersisted: undefined,
      finalApprovedAt: undefined,
      finalApprovalRunId: undefined,
    });
  }

  function updateRow(rowId: string, updater: (row: ImportEditableRow) => ImportEditableRow) {
    if (!session) {
      return;
    }
    refreshSession(session.editableRows.map((row) => (row.id === rowId ? updater(row) : row)));
  }

  function updateCatalogRoom(index: number, updater: (room: ImportCatalogRoom) => ImportCatalogRoom) {
    if (!session) {
      return;
    }

    const catalogRooms = [...(session.catalogRooms ?? [])];
    const currentRoom = catalogRooms[index];
    if (!currentRoom) {
      return;
    }

    catalogRooms[index] = updater(currentRoom);
    refreshSession(session.editableRows, catalogRooms);
  }

  function addCatalogRoom() {
    if (!session) {
      return;
    }

    refreshSession(session.editableRows, [
      ...(session.catalogRooms ?? []),
      {
        name: "",
        building: null,
        capacity: null,
        observation: "",
        specialRoomType: null,
      },
    ]);
  }

  function removeCatalogRoom(index: number) {
    if (!session) {
      return;
    }

    refreshSession(
      session.editableRows,
      (session.catalogRooms ?? []).filter((_, roomIndex) => roomIndex !== index),
    );
  }

  function updateTeacherConstraint(
    index: number,
    updater: (constraint: ImportTeacherConstraint) => ImportTeacherConstraint,
  ) {
    if (!session) {
      return;
    }

    const constraints = [...(session.teacherConstraints ?? [])];
    const currentConstraint = constraints[index];
    if (!currentConstraint) {
      return;
    }

    constraints[index] = updater(currentConstraint);
    refreshSession(session.editableRows, session.catalogRooms ?? [], constraints, session.buildingAccess ?? []);
  }

  function addTeacherConstraint() {
    if (!session) {
      return;
    }

    refreshSession(session.editableRows, session.catalogRooms ?? [], [
      ...(session.teacherConstraints ?? []),
      {
        teacherId: `manual_teacher_${Date.now()}`,
        teacherName: "",
        requiresGroundFloor: false,
        requiresElevator: false,
        avoidLongTransfers: false,
        maxTransferDistanceMeters: null,
        requiredRoomFeatures: [],
      },
    ], session.buildingAccess ?? []);
  }

  function removeTeacherConstraint(index: number) {
    if (!session) {
      return;
    }

    refreshSession(
      session.editableRows,
      session.catalogRooms ?? [],
      (session.teacherConstraints ?? []).filter((_, constraintIndex) => constraintIndex !== index),
      session.buildingAccess ?? [],
    );
  }

  function updateBuildingAccess(index: number, updater: (access: ImportBuildingAccess) => ImportBuildingAccess) {
    if (!session) {
      return;
    }

    const buildingAccess = [...(session.buildingAccess ?? [])];
    const currentAccess = buildingAccess[index];
    if (!currentAccess) {
      return;
    }

    buildingAccess[index] = updater(currentAccess);
    refreshSession(session.editableRows, session.catalogRooms ?? [], session.teacherConstraints ?? [], buildingAccess);
  }

  function updateAssignment(scheduleId: string, roomId: string) {
    if (!session) {
      return;
    }
    persistSession({
      ...session,
      payload: updateCurrentAssignment(session.payload, scheduleId, roomId),
      finalApprovedAt: undefined,
      finalApprovalRunId: undefined,
    });
  }

  function acceptAllSuggestions() {
    if (!session || !solverResponse?.assignments.length) {
      return;
    }

    let nextPayload = session.payload;
    for (const assignment of solverResponse.assignments) {
      if (!assignment.room_id) {
        continue;
      }
      nextPayload = updateCurrentAssignment(nextPayload, assignment.schedule_id, assignment.room_id);
    }

    persistSession({
      ...session,
      payload: nextPayload,
      finalApprovedAt: undefined,
      finalApprovalRunId: undefined,
      finalPersisted: undefined,
      finalPersistError: undefined,
    });
  }


  async function approveImport() {
    if (!session || errorCount > 0) {
      return;
    }
    setIsRunning(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/imports/approve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(session.payload),
      });
      const data = (await response.json()) as ApproveImportResponse;

      if (!response.ok || !data.success) {
        throw new Error(data.error || data.detail || "No se pudo guardar la importación.");
      }

      persistSession({
        ...session,
        approvedAt: new Date().toISOString(),
        approvalPersisted: data.persisted ?? true,
        approvalPersistError: data.persistError ?? data.detail,
      });

      if (data.persisted === false) {
        setNotice(data.persistError ?? data.message ?? "La importacion quedo aprobada localmente, pero no se guardo en Supabase.");
      }
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Error al intentar guardar la importación en la base de datos.",
      );
    } finally {
      setIsRunning(false);
    }
  }

  async function runSolver() {
    if (!session) {
      return;
    }
    setIsRunning(true);
    setError(null);
    setNotice(null);

    try {
      const response = await fetch("/api/imports/solve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(session.payload),
      });
      const data = (await response.json()) as SolverRunResponse | { error?: string; detail?: string };

      if (!response.ok || !("response" in data)) {
        const errorData = data as { error?: string; detail?: string };
        throw new Error(errorData.error || errorData.detail || "No se pudo ejecutar el solver.");
      }

      persistSession({
        ...session,
        solverResponse: data.response,
        solverRunId: data.runId || `solver-${Date.now()}`,
        solverPersisted: data.persisted,
        solverPersistError: data.persistError,
        finalApprovedAt: undefined,
        finalApprovalRunId: undefined,
      });

      if (!data.persisted) {
        setNotice(data.persistError ?? "El solver genero resultados, pero la corrida no se guardo en Supabase.");
      }
    } catch (runError) {
      setError(
        runError instanceof Error
          ? runError.message
          : "No se pudo ejecutar el solver.",
      );
    } finally {
      setIsRunning(false);
    }
  }

  async function finalizeAssignments() {
    if (!session || blockingFinalIssues.length > 0) {
      return;
    }
    setIsFinalizing(true);
    setError(null);
    setNotice(null);

    try {
      let workingSession = session;
      if (!workingSession.approvedAt) {
        const importResponse = await fetch("/api/imports/approve", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(workingSession.payload),
        });
        const importData = (await importResponse.json()) as ApproveImportResponse;

        if (!importResponse.ok || !importData.success) {
          throw new Error(importData.error || importData.detail || "No se pudo guardar la importacion antes de aprobar la asignacion final.");
        }

        workingSession = {
          ...workingSession,
          approvedAt: new Date().toISOString(),
          approvalPersisted: importData.persisted ?? true,
          approvalPersistError: importData.persistError ?? importData.detail,
        };
      }

      const response = await fetch("/api/imports/finalize", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          payload: workingSession.payload,
          runId: workingSession.solverRunId,
          solverResponse,
        }),
      });
      const data = (await response.json()) as FinalizeResponse;

      if (!response.ok || !data.success) {
        throw new Error(data.error || "No se pudo aprobar la asignacion final.");
      }

      persistSession({
        ...workingSession,
        finalApprovedAt: data.approvedAt,
        finalApprovalRunId: data.runId,
        finalPersisted: data.persisted,
        finalPersistError: data.persistError ?? data.detail,
      });

      if (!data.persisted) {
        setNotice(data.persistError ?? data.detail ?? "La asignacion final quedo aprobada localmente, pero no se guardo en Supabase.");
      }
    } catch (finalizeError) {
      setError(
        finalizeError instanceof Error
          ? finalizeError.message
          : "No se pudo aprobar la asignacion final.",
      );
    } finally {
      setIsFinalizing(false);
    }
  }

  function exportCsv() {
    if (!session) {
      return;
    }
    const csv = buildFinalAssignmentCsv(session, reviewRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `aulaflow-asignacion-final-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  if (!session) {
    return (
      <main className="min-h-screen px-4 py-5 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-4xl">
          <Card>
            <CardHeader>
              <CardTitle>Importacion no encontrada</CardTitle>
              <CardDescription>Vuelve a cargar el archivo desde /imports.</CardDescription>
            </CardHeader>
          </Card>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen px-4 py-5 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-5">
        <header className="flex flex-col gap-4 border-b border-border pb-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{session.fileName}</span>
              <Badge variant={session.approvedAt ? "default" : "outline"}>
                {session.approvedAt ? "Importacion aprobada" : "En revision"}
              </Badge>
              {session.finalApprovedAt && <Badge variant="default">Asignacion final aprobada</Badge>}
              <Badge variant={errorCount ? "destructive" : "secondary"}>{errorCount} errores</Badge>
              <Badge variant={warningCount ? "warning" : "secondary"}>{warningCount} advertencias</Badge>
              {typeof session.confidence === "number" && (
                <Badge variant={session.confidence >= 0.75 ? "secondary" : "warning"}>
                  {Math.round(session.confidence * 100)}% confianza
                </Badge>
              )}
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-normal sm:text-3xl">
              Revision y aprobacion de asignaciones
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm font-medium">
              <Link href="/" className="text-muted-foreground transition-colors hover:text-foreground">Dashboard</Link>
              <span className="text-muted-foreground/50">·</span>
              <Link href="/imports" className="text-primary transition-colors hover:text-primary/80">Importar Datos</Link>
              <span className="text-muted-foreground/50">·</span>
              <Link href="/assignment-runs" className="text-muted-foreground transition-colors hover:text-foreground">Corridas de Asignacion</Link>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Revisa sugerencias, corrige aulas y aprueba la version final.
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="outline" onClick={approveImport} disabled={errorCount > 0 || isRunning}>
              <Save className="h-4 w-4" />
              Aprobar importacion
            </Button>
            <Button onClick={runSolver} disabled={isRunning}>
              {isRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              Ejecutar solver
            </Button>
          </div>
        </header>

        {error && (
          <div className="rounded-lg border border-destructive/60 bg-destructive/10 p-4 text-sm">
            {error}
          </div>
        )}

        {notice && (
          <div className="rounded-lg border border-accent/60 bg-accent/10 p-4 text-sm">
            {notice}
          </div>
        )}

        <section className="grid gap-4 md:grid-cols-5">
          <Summary label="Grupos" value={session.payload.groups.length} />
          <Summary label="Aulas" value={session.payload.rooms.length} />
          <Summary label="Horarios" value={session.payload.schedules.length} />
          <Summary
            label={solverResponse ? "Pendientes finales" : "Sin asignar"}
            value={solverResponse ? blockingFinalIssues.length : unassignedRows.length}
          />
          <Summary label="Confianza" value={Math.round((session.confidence ?? 0) * 100)} suffix="%" />
        </section>

        {coverage && <CoveragePanel coverage={coverage} />}

        <section className="grid gap-5 xl:grid-cols-[1.2fr_0.8fr]">
          <EditableRowsTable rows={session.editableRows} onUpdateRow={updateRow} />
          <div className="space-y-5">
            <CatalogRoomsTable
              rooms={session.catalogRooms ?? []}
              onAddRoom={addCatalogRoom}
              onRemoveRoom={removeCatalogRoom}
              onUpdateRoom={updateCatalogRoom}
            />
            <OperationalParametersPanel
              teacherConstraints={session.teacherConstraints ?? []}
              buildingAccess={session.buildingAccess ?? []}
              onAddTeacher={addTeacherConstraint}
              onRemoveTeacher={removeTeacherConstraint}
              onUpdateTeacher={updateTeacherConstraint}
              onUpdateBuildingAccess={updateBuildingAccess}
            />
            <IssuesPanel issues={session.issues} />
          </div>
        </section>

        <AssignmentResultsBoard
          rows={reviewRows}
          rooms={roomOptions}
          hasSolverResponse={Boolean(solverResponse)}
          isFinalizing={isFinalizing}
          finalApprovedAt={session.finalApprovedAt}
          onChangeRoom={updateAssignment}
          onAcceptSuggestion={(scheduleId, roomId) => updateAssignment(scheduleId, roomId)}
          onAcceptAllSuggestions={acceptAllSuggestions}
          onApproveFinal={finalizeAssignments}
          onExportCsv={exportCsv}
        />
      </div>
    </main>
  );
}

function Summary({ label, value, suffix = "" }: { label: string; value: number; suffix?: string }) {
  return (
    <Card>
      <CardContent className="p-5">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-2 font-mono text-2xl font-semibold">{value}{suffix}</p>
      </CardContent>
    </Card>
  );
}

function CoveragePanel({ coverage }: { coverage: ImportCoverage }) {
  const items = [
    ["Grupos", coverage.groups],
    ["Alumnos totales", coverage.studentCounts],
    ["Horarios", coverage.schedules],
    ["Aulas", coverage.rooms],
    ["Capacidad de aulas", coverage.roomCapacities],
    ["Observaciones", coverage.observations],
    ["Maestros", coverage.teachers],
    ["Restricciones operativas", coverage.teacherConstraints],
    ["Distancias a edificios", coverage.buildingDistances],
  ] as const;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cobertura detectada</CardTitle>
        <CardDescription>Relación de datos encontrados antes de aprobar la importación</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {items.map(([label, ok]) => (
          <div key={label} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
            <span className="text-muted-foreground">{label}</span>
            <Badge variant={ok ? "secondary" : "outline"}>{ok ? "Detectado" : "Pendiente"}</Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function EditableRowsTable({
  rows,
  onUpdateRow,
}: {
  rows: ImportEditableRow[];
  onUpdateRow: (rowId: string, updater: (row: ImportEditableRow) => ImportEditableRow) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Datos detectados</CardTitle>
        <CardDescription>Edita grupo, maestro, alumnos, horario, aula, capacidad y observacion</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Grupo</TableHead>
              <TableHead>Maestro</TableHead>
              <TableHead>Alumnos</TableHead>
              <TableHead>Aula</TableHead>
              <TableHead>Cap.</TableHead>
              {editableDays.map((day) => (
                <TableHead key={day}>{dayLabels[day]}</TableHead>
              ))}
              <TableHead>Observacion</TableHead>
              <TableHead>Conf.</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <input
                    className="h-8 w-36 rounded-md border border-border bg-background px-2 text-sm"
                    value={row.groupName}
                    onChange={(event) => onUpdateRow(row.id, (current) => ({ ...current, groupName: event.target.value }))}
                  />
                </TableCell>
                <TableCell>
                  <input
                    className="h-8 w-36 rounded-md border border-border bg-background px-2 text-sm"
                    value={row.teacherName ?? ""}
                    onChange={(event) => onUpdateRow(row.id, (current) => ({ ...current, teacherName: event.target.value || null }))}
                  />
                </TableCell>
                <TableCell>
                  <input
                    className="h-8 w-20 rounded-md border border-border bg-background px-2 text-sm"
                    inputMode="numeric"
                    value={row.totalStudents ?? ""}
                    onChange={(event) =>
                      onUpdateRow(row.id, (current) => ({
                        ...current,
                        totalStudents: Number.parseInt(event.target.value, 10) || null,
                      }))
                    }
                  />
                </TableCell>
                <TableCell>
                  <input
                    className="h-8 w-32 rounded-md border border-border bg-background px-2 text-sm"
                    value={row.roomName}
                    onChange={(event) => onUpdateRow(row.id, (current) => ({ ...current, roomName: event.target.value }))}
                  />
                </TableCell>
                <TableCell>
                  <input
                    className="h-8 w-20 rounded-md border border-border bg-background px-2 text-sm"
                    inputMode="numeric"
                    value={row.roomCapacity ?? ""}
                    onChange={(event) =>
                      onUpdateRow(row.id, (current) => ({
                        ...current,
                        roomCapacity: Number.parseInt(event.target.value, 10) || null,
                      }))
                    }
                  />
                </TableCell>
                {editableDays.map((day) => (
                  <TableCell key={day}>
                    <TimeInput row={row} day={day} onUpdateRow={onUpdateRow} />
                  </TableCell>
                ))}
                <TableCell>
                  <input
                    className="h-8 w-44 rounded-md border border-border bg-background px-2 text-sm"
                    value={row.observation}
                    onChange={(event) => onUpdateRow(row.id, (current) => ({ ...current, observation: event.target.value }))}
                  />
                </TableCell>
                <TableCell>
                  <Badge variant={(row.rowConfidence ?? 0) >= 0.75 ? "secondary" : "warning"}>
                    {Math.round((row.rowConfidence ?? 0) * 100)}%
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

const roomTypeOptions = [
  { value: "", label: "Normal" },
  { value: "ingles", label: "Ingles" },
  { value: "maestria", label: "Maestria" },
  { value: "camara_gesell", label: "Camara Gesell" },
  { value: "computo", label: "Computo" },
  { value: "laboratorio", label: "Laboratorio" },
  { value: "auditorio", label: "Auditorio" },
];

function CatalogRoomsTable({
  rooms,
  onAddRoom,
  onRemoveRoom,
  onUpdateRoom,
}: {
  rooms: ImportCatalogRoom[];
  onAddRoom: () => void;
  onRemoveRoom: (index: number) => void;
  onUpdateRoom: (index: number, updater: (room: ImportCatalogRoom) => ImportCatalogRoom) => void;
}) {
  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Catalogo de aulas</CardTitle>
          <CardDescription>Edita capacidad, edificio y tipo antes de ejecutar el solver</CardDescription>
        </div>
        <Button size="sm" variant="outline" onClick={onAddRoom}>
          <Plus className="h-4 w-4" />
          Agregar
        </Button>
      </CardHeader>
      <CardContent>
        {!rooms.length ? (
          <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
            No se detectaron aulas de catalogo. Agrega aulas manualmente para que el solver pueda asignar.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Aula</TableHead>
                <TableHead>Cap.</TableHead>
                <TableHead>Edificio</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Observacion</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rooms.map((room, index) => (
                <TableRow key={`${room.id ?? room.rowNumber ?? index}-${room.name}`}>
                  <TableCell>
                    <input
                      className="h-8 w-24 rounded-md border border-border bg-background px-2 text-sm"
                      value={room.name}
                      onChange={(event) =>
                        onUpdateRoom(index, (current) => ({ ...current, name: event.target.value }))
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <input
                      className="h-8 w-16 rounded-md border border-border bg-background px-2 text-sm"
                      inputMode="numeric"
                      value={room.capacity ?? ""}
                      onChange={(event) =>
                        onUpdateRoom(index, (current) => ({
                          ...current,
                          capacity: Number.parseInt(event.target.value, 10) || null,
                        }))
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <input
                      className="h-8 w-20 rounded-md border border-border bg-background px-2 text-sm"
                      value={room.building ?? ""}
                      onChange={(event) =>
                        onUpdateRoom(index, (current) => ({ ...current, building: event.target.value || null }))
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <select
                      className="h-8 w-32 rounded-md border border-border bg-background px-2 text-sm"
                      value={room.specialRoomType ?? ""}
                      onChange={(event) =>
                        onUpdateRoom(index, (current) => ({
                          ...current,
                          specialRoomType: event.target.value || null,
                        }))
                      }
                    >
                      {roomTypeOptions.map((option) => (
                        <option key={option.value || "normal"} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </TableCell>
                  <TableCell>
                    <input
                      className="h-8 w-32 rounded-md border border-border bg-background px-2 text-sm"
                      value={room.observation ?? ""}
                      onChange={(event) =>
                        onUpdateRoom(index, (current) => ({ ...current, observation: event.target.value }))
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Quitar aula"
                      onClick={() => onRemoveRoom(index)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function OperationalParametersPanel({
  teacherConstraints,
  buildingAccess,
  onAddTeacher,
  onRemoveTeacher,
  onUpdateTeacher,
  onUpdateBuildingAccess,
}: {
  teacherConstraints: ImportTeacherConstraint[];
  buildingAccess: ImportBuildingAccess[];
  onAddTeacher: () => void;
  onRemoveTeacher: (index: number) => void;
  onUpdateTeacher: (index: number, updater: (constraint: ImportTeacherConstraint) => ImportTeacherConstraint) => void;
  onUpdateBuildingAccess: (index: number, updater: (access: ImportBuildingAccess) => ImportBuildingAccess) => void;
}) {
  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Parámetros operativos</CardTitle>
          <CardDescription>Configura maestros, accesibilidad operativa y distancia desde estacionamiento</CardDescription>
        </div>
        <Button size="sm" variant="outline" onClick={onAddTeacher}>
          <Plus className="h-4 w-4" />
          Maestro
        </Button>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-3">
          <div className="text-sm font-medium">Maestros asignados</div>
          {!teacherConstraints.length ? (
            <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
              No se detectaron maestros. Puedes capturarlos en las filas o agregarlos aquí.
            </div>
          ) : (
            <div className="space-y-3">
              {teacherConstraints.map((constraint, index) => (
                <div key={`${constraint.teacherId || index}-${constraint.teacherName}`} className="rounded-lg border border-border p-3">
                  <div className="grid gap-3 md:grid-cols-[1fr_0.9fr_auto]">
                    <label className="space-y-1 text-xs text-muted-foreground">
                      Maestro
                      <input
                        className="h-8 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground"
                        value={constraint.teacherName}
                        onChange={(event) =>
                          onUpdateTeacher(index, (current) => ({ ...current, teacherName: event.target.value }))
                        }
                      />
                    </label>
                    <label className="space-y-1 text-xs text-muted-foreground">
                      Equipo requerido
                      <input
                        className="h-8 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground"
                        placeholder="audio, cámara, computadoras"
                        value={constraint.requiredRoomFeatures.join(", ")}
                        onChange={(event) =>
                          onUpdateTeacher(index, (current) => ({
                            ...current,
                            requiredRoomFeatures: event.target.value
                              .split(",")
                              .map((value) => value.trim())
                              .filter(Boolean),
                          }))
                        }
                      />
                    </label>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="Quitar maestro"
                      onClick={() => onRemoveTeacher(index)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
                    <label className="flex items-center gap-2 rounded-md border border-border px-2 py-2">
                      <input
                        type="checkbox"
                        checked={constraint.requiresGroundFloor}
                        onChange={(event) =>
                          onUpdateTeacher(index, (current) => ({
                            ...current,
                            requiresGroundFloor: event.target.checked,
                          }))
                        }
                      />
                      Planta baja
                    </label>
                    <label className="flex items-center gap-2 rounded-md border border-border px-2 py-2">
                      <input
                        type="checkbox"
                        checked={constraint.requiresElevator}
                        onChange={(event) =>
                          onUpdateTeacher(index, (current) => ({
                            ...current,
                            requiresElevator: event.target.checked,
                          }))
                        }
                      />
                      Elevador
                    </label>
                    <label className="flex items-center gap-2 rounded-md border border-border px-2 py-2">
                      <input
                        type="checkbox"
                        checked={constraint.avoidLongTransfers}
                        onChange={(event) =>
                          onUpdateTeacher(index, (current) => ({
                            ...current,
                            avoidLongTransfers: event.target.checked,
                          }))
                        }
                      />
                      Evitar traslados largos
                    </label>
                  </div>
                  <label className="mt-3 block space-y-1 text-xs text-muted-foreground">
                    Distancia máxima sugerida
                    <input
                      className="h-8 w-36 rounded-md border border-border bg-background px-2 text-sm text-foreground"
                      inputMode="numeric"
                      value={constraint.maxTransferDistanceMeters ?? ""}
                      onChange={(event) =>
                        onUpdateTeacher(index, (current) => ({
                          ...current,
                          maxTransferDistanceMeters: Number.parseInt(event.target.value, 10) || null,
                        }))
                      }
                    />
                  </label>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <div className="text-sm font-medium">Distancia desde estacionamiento de maestros</div>
          <div className="grid gap-2 sm:grid-cols-3">
            {buildingAccess.map((access, index) => (
              <label key={access.buildingId} className="space-y-1 text-xs text-muted-foreground">
                {access.buildingName}
                <input
                  className="h-8 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground"
                  inputMode="numeric"
                  placeholder="metros"
                  value={access.distanceFromTeacherParkingMeters ?? ""}
                  onChange={(event) =>
                    onUpdateBuildingAccess(index, (current) => ({
                      ...current,
                      distanceFromTeacherParkingMeters: Number.parseInt(event.target.value, 10) || null,
                    }))
                  }
                />
              </label>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function TimeInput({
  row,
  day,
  onUpdateRow,
}: {
  row: ImportEditableRow;
  day: DayOfWeek;
  onUpdateRow: (rowId: string, updater: (row: ImportEditableRow) => ImportEditableRow) => void;
}) {
  return (
    <input
      className="h-8 w-28 rounded-md border border-border bg-background px-2 text-sm"
      placeholder="7:00 A 13:00"
      value={row.schedules[day] ?? ""}
      onChange={(event) =>
        onUpdateRow(row.id, (current) => ({
          ...current,
          schedules: {
            ...current.schedules,
            [day]: event.target.value,
          },
        }))
      }
    />
  );
}

function IssuesPanel({ issues }: { issues: ImportSession["issues"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Errores y advertencias</CardTitle>
        <CardDescription>Corrige errores antes de confirmar</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!issues.length && (
          <div className="flex gap-2 rounded-lg border border-border p-3 text-sm">
            <CheckCircle2 className="h-4 w-4 text-primary" />
            Los datos estan listos para confirmar.
          </div>
        )}
        {issues.map((issue, index) => (
          <div key={`${issue.code}-${index}`} className="flex gap-3 rounded-lg border border-border p-3">
            <AlertTriangle
              className={cn(
                "mt-0.5 h-4 w-4 shrink-0",
                issue.severity === "error" ? "text-destructive" : "text-accent",
              )}
            />
            <div>
              <Badge variant={issue.severity === "error" ? "destructive" : "warning"}>{issue.code}</Badge>
              <p className="mt-2 text-sm text-muted-foreground">{issue.message}</p>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function AssignmentResultsBoard({
  rows,
  rooms,
  hasSolverResponse,
  isFinalizing,
  finalApprovedAt,
  onChangeRoom,
  onAcceptSuggestion,
  onAcceptAllSuggestions,
  onApproveFinal,
  onExportCsv,
}: {
  rows: AssignmentReviewRow[];
  rooms: Room[];
  hasSolverResponse: boolean;
  isFinalizing: boolean;
  finalApprovedAt?: string;
  onChangeRoom: (scheduleId: string, roomId: string) => void;
  onAcceptSuggestion: (scheduleId: string, roomId: string) => void;
  onAcceptAllSuggestions: () => void;
  onApproveFinal: () => void;
  onExportCsv: () => void;
}) {
  const blockingRows = rows.filter((row) => row.status === "conflict" || row.status === "unassigned");
  const suggestedRows = rows.filter((row) => row.suggestedRoom);

  return (
    <Card>
      <CardHeader className="gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <CardTitle>Resultados y asignacion final</CardTitle>
          <CardDescription>Revisa conflictos, acepta sugerencias o cambia aulas manualmente</CardDescription>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="outline" onClick={onAcceptAllSuggestions} disabled={!hasSolverResponse || !suggestedRows.length}>
            <CheckCircle2 className="h-4 w-4" />
            Aceptar sugerencias
          </Button>
          <Button variant="outline" onClick={onExportCsv} disabled={!rows.length}>
            <Download className="h-4 w-4" />
            Exportar CSV
          </Button>
          <Button onClick={onApproveFinal} disabled={!hasSolverResponse || blockingRows.length > 0 || isFinalizing}>
            {isFinalizing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            Aprobar asignacion final
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!hasSolverResponse && (
          <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            Ejecuta el solver para ver sugerencias, conflictos y explicaciones.
          </div>
        )}
        {finalApprovedAt && (
          <div className="rounded-lg border border-primary/40 bg-primary/10 p-3 text-sm">
            Asignacion final aprobada el {new Date(finalApprovedAt).toLocaleString()}.
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Estado</TableHead>
              <TableHead>Grupo</TableHead>
              <TableHead>Horario</TableHead>
              <TableHead>Alumnos</TableHead>
              <TableHead>Aula actual</TableHead>
              <TableHead>Aula sugerida</TableHead>
              <TableHead>Aula final</TableHead>
              <TableHead>Conflictos / advertencias</TableHead>
              <TableHead>Explicacion</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.schedule.id}>
                <TableCell>
                  <StatusBadge status={row.status} />
                </TableCell>
                <TableCell>
                  <div className="font-medium">{row.group?.name ?? "Grupo desconocido"}</div>
                  <div className="text-xs text-muted-foreground">{row.group?.program_id ?? "Sin programa"}</div>
                </TableCell>
                <TableCell>
                  <div className="font-medium">{dayLabels[row.schedule.day]}</div>
                  <div className="text-xs text-muted-foreground">{row.schedule.start_time}-{row.schedule.end_time}</div>
                </TableCell>
                <TableCell>{row.schedule.expected_students ?? row.group?.size ?? "-"}</TableCell>
                <TableCell>
                  <RoomLabel room={row.currentRoom} />
                </TableCell>
                <TableCell>
                  {row.suggestedRoom ? (
                    <div className="space-y-2">
                      <RoomLabel room={row.suggestedRoom} />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onAcceptSuggestion(row.schedule.id, row.suggestedRoom!.id)}
                      >
                        Aceptar
                      </Button>
                    </div>
                  ) : (
                    <span className="text-sm text-muted-foreground">Sin sugerencia</span>
                  )}
                </TableCell>
                <TableCell>
                  <select
                    className="h-9 w-44 rounded-md border border-border bg-background px-2 text-sm"
                    value={row.currentAssignment?.room_id ?? ""}
                    onChange={(event) => onChangeRoom(row.schedule.id, event.target.value)}
                  >
                    <option value="">Sin aula</option>
                    {rooms.map((room) => (
                      <option key={room.id} value={room.id}>
                        {room.name} · {room.capacity}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-muted-foreground">{row.validation.messages[0]}</p>
                </TableCell>
                <TableCell>
                  <IssueList conflicts={row.conflicts} warnings={row.warnings} validation={row.validation} />
                </TableCell>
                <TableCell className="min-w-64 text-sm text-muted-foreground">
                  {row.explanation}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function StatusBadge({ status }: { status: FinalStatus }) {
  const labels: Record<FinalStatus, string> = {
    correct: "Correcto",
    warning: "Advertencia",
    conflict: "Conflicto",
    unassigned: "Sin asignacion",
  };
  const variants: Record<FinalStatus, "secondary" | "warning" | "destructive" | "outline"> = {
    correct: "secondary",
    warning: "warning",
    conflict: "destructive",
    unassigned: "outline",
  };
  return <Badge variant={variants[status]}>{labels[status]}</Badge>;
}

function RoomLabel({ room }: { room?: Room }) {
  if (!room) {
    return <span className="text-sm text-muted-foreground">Sin aula</span>;
  }

  return (
    <div>
      <div className="font-medium">{room.name}</div>
      <div className="text-xs text-muted-foreground">Cap. {room.capacity} · {room.room_type}</div>
    </div>
  );
}

function IssueList({
  conflicts,
  warnings,
  validation,
}: {
  conflicts: Conflict[];
  warnings: SolverWarning[];
  validation: AssignmentEditStatus;
}) {
  const validationMessages = validation.ok ? [] : validation.messages;
  const items = [
    ...validationMessages,
    ...(validation.warnings ?? []),
    ...conflicts.map((conflict) => conflict.message),
    ...warnings.map((warning) => warning.message),
  ];

  if (!items.length) {
    return <span className="text-sm text-muted-foreground">Sin hallazgos</span>;
  }

  return (
    <div className="space-y-1">
      {items.slice(0, 3).map((message, index) => (
        <p key={`${message}-${index}`} className="text-xs text-muted-foreground">{message}</p>
      ))}
    </div>
  );
}

function normalizeOperationalSession(session: ImportSession): ImportSession {
  const result = buildImportPayload({
    rows: session.editableRows,
    catalogRooms: session.catalogRooms ?? [],
    teacherConstraints: session.teacherConstraints ?? [],
    buildingAccess: session.buildingAccess ?? [],
    registeredRoomNames: ["Aula 1 C", "Aula 3 C", "Aula 10 B"],
  });

  return {
    ...session,
    issues: result.issues,
    payload: result.payload,
    catalogRooms: result.catalogRooms,
    teacherConstraints: result.teacherConstraints,
    buildingAccess: result.buildingAccess,
    coverage: result.coverage,
  };
}

function buildAssignmentReviewRows(session: ImportSession, response?: SolveResponse): AssignmentReviewRow[] {
  const currentMapped = (session.payload.current_assignments ?? []).map((curr) => {
    const s = session.payload.schedules.find((item) => item.id === curr.schedule_id);
    return {
      schedule_id: curr.schedule_id,
      group_id: curr.group_id ?? s?.group_id ?? "",
      room_id: curr.room_id,
      day: s?.day ?? "monday",
      start_time: s?.start_time ?? "00:00",
      end_time: s?.end_time ?? "00:00",
      score: 1.0,
      explanation: "Asignación manual",
      warnings: [],
      source: "current" as const,
    };
  });
  const localVal = validateAssignments(session.payload, currentMapped);

  const assignmentsBySchedule = new Map((response?.assignments ?? []).map((assignment) => [assignment.schedule_id, assignment]));
  
  // Usar los conflictos y advertencias calculados en tiempo real localmente
  const conflictsBySchedule = groupBySchedule(localVal.conflicts);
  const warningsBySchedule = groupBySchedule(localVal.warnings);
  const explanationsBySchedule = new Map((response?.explanations ?? []).map((explanation) => [explanation.schedule_id, explanation.message]));

  return session.payload.schedules.map((schedule) => {
    const group = session.payload.groups.find((item) => item.id === schedule.group_id);
    const currentAssignment = session.payload.current_assignments?.find((item) => item.schedule_id === schedule.id);
    const currentRoom = session.payload.rooms.find((item) => item.id === currentAssignment?.room_id);
    const suggestedAssignment = assignmentsBySchedule.get(schedule.id);
    const suggestedRoom = session.payload.rooms.find((item) => item.id === suggestedAssignment?.room_id);
    const validation = validateAssignmentEdit({
      payload: session.payload,
      scheduleId: schedule.id,
      roomId: currentAssignment?.room_id ?? "",
    });
    const conflicts = conflictsBySchedule.get(schedule.id) ?? [];
    const warnings = [
      ...(warningsBySchedule.get(schedule.id) ?? []),
      ...((suggestedAssignment?.warnings ?? []).map((code) => ({
        code,
        severity: "warning" as const,
        schedule_id: schedule.id,
        group_id: schedule.group_id,
        room_id: suggestedAssignment?.room_id,
        message: code,
      }))),
    ];
    const hasFinalAssignment = Boolean(currentAssignment?.room_id);
    const status = resolveFinalStatus({
      hasFinalAssignment,
      validation,
      warnings,
      conflicts,
      suggestedAccepted: Boolean(
        suggestedAssignment?.room_id &&
        currentAssignment?.room_id === suggestedAssignment.room_id,
      ),
    });

    return {
      schedule,
      group,
      currentAssignment,
      currentRoom,
      suggestedAssignment,
      suggestedRoom,
      finalRoom: currentRoom,
      validation,
      conflicts,
      warnings,
      explanation: suggestedAssignment?.explanation ?? explanationsBySchedule.get(schedule.id) ?? "Sin sugerencia del solver.",
      status,
    };
  });
}

function resolveFinalStatus({
  hasFinalAssignment,
  validation,
  warnings,
  conflicts,
  suggestedAccepted,
}: {
  hasFinalAssignment: boolean;
  validation: AssignmentEditStatus;
  warnings: SolverWarning[];
  conflicts: Conflict[];
  suggestedAccepted: boolean;
}): FinalStatus {
  if (!hasFinalAssignment) {
    return "unassigned";
  }
  if (!validation.ok) {
    return "conflict";
  }
  if ((validation.warnings?.length ?? 0) > 0 || warnings.length > 0 || (conflicts.length > 0 && !suggestedAccepted)) {
    return "warning";
  }
  return "correct";
}

function groupBySchedule<T extends { schedule_id?: string | null }>(items: T[]) {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    if (!item.schedule_id) {
      continue;
    }
    grouped.set(item.schedule_id, [...(grouped.get(item.schedule_id) ?? []), item]);
  }
  return grouped;
}

function buildFinalAssignmentCsv(session: ImportSession, rows: AssignmentReviewRow[]) {
  const headers = [
    "grupo",
    "maestro",
    "alumnos",
    "lunes",
    "martes",
    "miercoles",
    "jueves",
    "viernes",
    "aula_final",
    "capacidad",
    "observaciones",
    "estado",
  ];

  const lines = session.editableRows.map((row) => {
    const group = session.payload.groups.find((item) => item.name === row.groupName);
    const groupRows = rows.filter((item) => item.group?.id === group?.id);
    const finalRooms = Array.from(new Set(groupRows.map((item) => item.currentRoom?.name).filter(Boolean)));
    const capacities = Array.from(new Set(groupRows.map((item) => item.currentRoom?.capacity).filter(Boolean)));
    const status = groupRows.some((item) => item.status === "conflict" || item.status === "unassigned")
      ? "conflicto"
      : groupRows.some((item) => item.status === "warning")
        ? "advertencia"
        : "correcto";

    return [
      row.groupName,
      row.teacherName ?? "",
      row.totalStudents ?? "",
      row.schedules.monday ?? "",
      row.schedules.tuesday ?? "",
      row.schedules.wednesday ?? "",
      row.schedules.thursday ?? "",
      row.schedules.friday ?? "",
      finalRooms.join(" / "),
      capacities.join(" / "),
      row.observation,
      status,
    ].map(escapeCsvValue).join(",");
  });

  return [headers.join(","), ...lines].join("\r\n");
}

function escapeCsvValue(value: unknown) {
  const text = String(value ?? "");
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, "\"\"")}"`;
  }
  return text;
}
