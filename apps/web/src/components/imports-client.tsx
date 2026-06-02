"use client";

import { AlertTriangle, CheckCircle2, FileSearch, Loader2, RotateCcw, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useRef, useState } from "react";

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
import { summarizeImportCoverage } from "@/lib/imports/import-parser";
import { saveImportSession } from "@/lib/imports/import-storage";
import type { ImportCoverage, ImportIssue, ImportSession } from "@/lib/imports/import-types";

type AnalyzeSummary = {
  confidence: number;
  tables: number;
  rows: number;
  groups: number;
  rooms: number;
  schedules: number;
  assignments: number;
  issues: number;
  warnings: number;
  errors: number;
  coverage?: ImportCoverage;
};

type AnalyzeResponse = {
  import_id?: string;
  summary?: AnalyzeSummary;
  session?: ImportSession;
  error?: string;
  fallbackMessage?: string;
};

const acceptedFormats = ".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.csv";

export function ImportsClient() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState("");
  const [session, setSession] = useState<ImportSession | null>(null);
  const [summary, setSummary] = useState<AnalyzeSummary | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackMessage, setFallbackMessage] = useState<string | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);

  async function handleFile(file: File | undefined) {
    if (!file) {
      return;
    }

    setFileName(file.name);
    setLastFile(file);
    setSession(null);
    setSummary(null);
    setError(null);
    setFallbackMessage(null);
    setIsAnalyzing(true);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/imports/analyze", {
        method: "POST",
        body: formData,
      });
      const data = (await response.json()) as AnalyzeResponse;

      if (!response.ok && !data.session) {
        throw new Error(data.error ?? "No se pudo analizar el documento.");
      }

      if (data.session) {
        setSession(data.session);
      }
      if (data.summary) {
        setSummary(data.summary);
      }
      if (data.fallbackMessage) {
        setFallbackMessage(data.fallbackMessage);
      }
    } catch (analyzeError) {
      setError(
        analyzeError instanceof Error
          ? analyzeError.message
          : "No se pudo analizar el documento.",
      );
    } finally {
      setIsAnalyzing(false);
    }
  }

  function retryAnalysis() {
    if (isAnalyzing) {
      return;
    }

    const file = lastFile ?? fileInputRef.current?.files?.[0];
    if (!file) {
      setError("No se pudo reutilizar el archivo. Seleccionalo nuevamente.");
      return;
    }

    void handleFile(file);
  }

  function openReview() {
    if (!session) {
      return;
    }

    saveImportSession(session);
    router.push(`/imports/${session.id}/review`);
  }

  const canReview = Boolean(session?.editableRows.length);
  const coverage = session
    ? session.coverage ??
      summarizeImportCoverage({
        rows: session.editableRows,
        catalogRooms: session.catalogRooms ?? [],
        teacherConstraints: session.teacherConstraints ?? [],
        buildingAccess: session.buildingAccess ?? [],
      })
    : summary?.coverage;

  return (
    <main className="min-h-screen px-4 py-5 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-5">
        <header className="border-b border-border pb-5">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <FileSearch className="h-4 w-4 text-primary" />
            <span>Fase 4 · importacion inteligente</span>
          </div>
          <h1 className="mt-2 text-2xl font-semibold tracking-normal sm:text-3xl">
            Importar datos escolares
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm font-medium">
            <Link href="/" className="text-muted-foreground transition-colors hover:text-foreground">Dashboard</Link>
            <span className="text-muted-foreground/50">·</span>
            <Link href="/imports" className="text-primary transition-colors hover:text-primary/80">Importar Datos</Link>
            <span className="text-muted-foreground/50">·</span>
            <Link href="/assignment-runs" className="text-muted-foreground transition-colors hover:text-foreground">Corridas de Asignacion</Link>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Sube PDF, imagen, Excel o CSV. AulaFlow detecta la tabla y te muestra solo lo que necesita revision.
          </p>
        </header>

        <section className="grid gap-5 lg:grid-cols-[0.85fr_1.15fr]">
          <Card>
            <CardHeader>
              <CardTitle>Documento</CardTitle>
              <CardDescription>PDF, imagen, Excel o CSV con grupos, horarios y aulas</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border p-8 text-center hover:bg-secondary/40">
                {isAnalyzing ? (
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                ) : (
                  <Upload className="h-6 w-6 text-primary" />
                )}
                <span className="text-sm font-medium">
                  {isAnalyzing ? "Analizando documento" : fileName || "Seleccionar archivo"}
                </span>
                <span className="text-xs text-muted-foreground">
                  No necesitas mapear columnas manualmente.
                </span>
                <input
                  ref={fileInputRef}
                  className="hidden"
                  type="file"
                  accept={acceptedFormats}
                  onChange={(event) => void handleFile(event.target.files?.[0])}
                />
              </label>

              {error && (
                <Notice tone="error" title="No se pudo analizar">
                  <div className="space-y-3">
                    <p>{error}</p>
                    {(lastFile || fileName) && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={retryAnalysis}
                        disabled={isAnalyzing}
                      >
                        {isAnalyzing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <RotateCcw className="h-4 w-4" />
                        )}
                        Reintentar analisis
                      </Button>
                    )}
                  </div>
                </Notice>
              )}

              {fallbackMessage && (
                <Notice tone="warning" title="Revisa el documento">
                  {fallbackMessage}
                </Notice>
              )}

              {summary && (
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <SummaryPill label="Confianza" value={`${Math.round(summary.confidence * 100)}%`} />
                  <SummaryPill label="Filas" value={summary.rows} />
                  <SummaryPill label="Grupos" value={summary.groups} />
                  <SummaryPill label="Horarios" value={summary.schedules} />
                  <SummaryPill label="Aulas" value={summary.rooms} />
                  <SummaryPill label="Hallazgos" value={summary.issues} />
                </div>
              )}

              {coverage && <CoveragePanel coverage={coverage} />}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Resultado detectado</CardTitle>
              <CardDescription>Datos estructurados listos para revision</CardDescription>
            </CardHeader>
            <CardContent>
              {!session && !isAnalyzing && (
                <EmptyState text="Carga un documento para detectar la tabla de asignacion." />
              )}
              {isAnalyzing && (
                <EmptyState text="Analizando grupos, horarios, aulas, capacidad y observaciones." />
              )}
              {session && (
                <DetectedRowsTable session={session} />
              )}
            </CardContent>
          </Card>
        </section>

        {session && (
          <section className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
            <IssuesPanel issues={session.issues} />
            <NotesPanel session={session} />
          </section>
        )}

        <div className="flex justify-end">
          <Button disabled={!canReview || isAnalyzing} onClick={openReview}>
            Revisar datos detectados
          </Button>
        </div>
      </div>
    </main>
  );
}

function SummaryPill({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold">{value}</p>
    </div>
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
    <div className="rounded-lg border border-border p-3 text-sm">
      <div className="font-medium">Cobertura detectada</div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {items.map(([label, ok]) => (
          <div key={label} className="flex items-center justify-between gap-3 rounded-md border border-border px-2 py-1.5">
            <span className="text-muted-foreground">{label}</span>
            <Badge variant={ok ? "secondary" : "outline"}>{ok ? "Detectado" : "Pendiente"}</Badge>
          </div>
        ))}
      </div>
    </div>
  );
}

function DetectedRowsTable({ session }: { session: ImportSession }) {
  const catalogRooms = session.catalogRooms ?? [];

  return (
    <div className="space-y-4">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Grupo</TableHead>
            <TableHead>Maestro</TableHead>
            <TableHead>Alumnos</TableHead>
            <TableHead>Aula</TableHead>
            <TableHead>Cap.</TableHead>
            <TableHead>Conf.</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {session.editableRows.slice(0, 8).map((row) => (
            <TableRow key={row.id}>
              <TableCell>{row.groupName || "Sin grupo"}</TableCell>
              <TableCell>{row.teacherName || "Pendiente"}</TableCell>
              <TableCell>{row.totalStudents ?? "Pendiente"}</TableCell>
              <TableCell>{row.roomName || (catalogRooms.length ? "Por asignar" : "Sin aula")}</TableCell>
              <TableCell>{row.roomCapacity ?? (catalogRooms.length ? "Catalogo" : "Pendiente")}</TableCell>
              <TableCell>
                <Badge variant={(row.rowConfidence ?? 0) >= 0.75 ? "secondary" : "warning"}>
                  {Math.round((row.rowConfidence ?? 0) * 100)}%
                </Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {catalogRooms.length > 0 && (
        <div className="rounded-lg border border-border p-3 text-sm">
          <div className="font-medium">Aulas detectadas: {catalogRooms.length}</div>
          <div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground">
            {catalogRooms.slice(0, 10).map((room, index) => (
              <span key={`${room.name}-${index}`} className="rounded-md border border-border px-2 py-1">
                {room.name} · {room.capacity ?? "sin cap."}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function IssuesPanel({ issues }: { issues: ImportIssue[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Advertencias</CardTitle>
        <CardDescription>Se revisan antes de aprobar</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!issues.length && (
          <div className="flex gap-2 rounded-lg border border-border p-3 text-sm">
            <CheckCircle2 className="h-4 w-4 text-primary" />
            No hay errores detectados.
          </div>
        )}
        {issues.slice(0, 8).map((issue, index) => (
          <div key={`${issue.code}-${index}`} className="flex gap-3 rounded-lg border border-border p-3">
            <AlertTriangle className={issue.severity === "error" ? "mt-0.5 h-4 w-4 text-destructive" : "mt-0.5 h-4 w-4 text-accent"} />
            <div>
              <Badge variant={issue.severity === "error" ? "destructive" : "warning"}>
                {issue.code}
              </Badge>
              <p className="mt-2 text-sm text-muted-foreground">{issue.message}</p>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function NotesPanel({ session }: { session: ImportSession }) {
  const notes = [
    ...(session.globalIssues ?? []),
    ...(session.normalizationNotes ?? []),
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Notas de normalizacion</CardTitle>
        <CardDescription>Contexto del documento analizado</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!notes.length && <EmptyState text="Sin notas adicionales." />}
        {notes.map((note, index) => (
          <div key={`${note}-${index}`} className="rounded-lg border border-border p-3 text-sm text-muted-foreground">
            {note}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function Notice({
  tone,
  title,
  children,
}: {
  tone: "error" | "warning";
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={tone === "error" ? "rounded-lg border border-destructive/60 bg-destructive/10 p-3 text-sm" : "rounded-lg border border-accent/60 bg-accent/10 p-3 text-sm"}>
      <div className="font-medium">{title}</div>
      <div className="mt-1 text-muted-foreground">{children}</div>
    </div>
  );
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="flex min-h-28 items-center justify-center rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
      {text}
    </div>
  );
}
