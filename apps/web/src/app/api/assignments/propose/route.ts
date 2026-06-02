import type { SolvePayload, SolveResponse, Assignment, Explanation } from "@aulas/shared";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import { getDbPool } from "@/lib/server/db";
import { getServerEnv } from "@/lib/server/env";
import { proposeAssignmentsWithGemini } from "@/lib/gemini/assignment-proposer";
import { validateAssignments } from "@/lib/assignment/validator";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as SolvePayload;

    const apiKey = getServerEnv("GEMINI_API_KEY");
    if (!apiKey) {
      return NextResponse.json(
        {
          error: "Falta configurar GEMINI_API_KEY en el servidor.",
          fallbackMessage: "No se pudo generar la propuesta porque Gemini no está configurado.",
        },
        { status: 500 }
      );
    }

    const model = getServerEnv("GEMINI_MODEL") || "gemini-2.5-flash";

    // 1. Obtener propuesta inteligente de la API de Gemini
    const geminiResult = await proposeAssignmentsWithGemini({
      payload,
      apiKey,
      model,
    });

    // 2. Mapear la propuesta al formato de Assignment completo
    const mappedAssignments: Assignment[] = geminiResult.assignments.map((pa) => {
      const schedule = payload.schedules.find((s) => s.id === pa.schedule_id);
      const currentAss = payload.current_assignments?.find((c) => c.schedule_id === pa.schedule_id);
      
      return {
        schedule_id: pa.schedule_id,
        group_id: schedule?.group_id ?? "",
        room_id: pa.room_id ?? "",
        day: schedule?.day ?? "monday",
        start_time: schedule?.start_time ?? "00:00",
        end_time: schedule?.end_time ?? "00:00",
        score: pa.room_id ? 1.0 : 0.0,
        explanation: pa.explanation || (pa.room_id ? "Asignación recomendada por Gemini" : "No asignado"),
        warnings: [],
        source: "suggested",
        replaces_room_id: currentAss?.room_id ?? null,
      };
    });

    // 3. Ejecutar el validador en TypeScript local de forma determinista
    const validationResult = validateAssignments(payload, mappedAssignments);

    // Actualizar los códigos de advertencia en cada asignación
    for (const ass of mappedAssignments) {
      ass.warnings = validationResult.warnings
        .filter((w) => w.schedule_id === ass.schedule_id)
        .map((w) => w.code);
    }

    // 4. Formatear las explicaciones según la interfaz SolveResponse / Explanation
    const explanations: Explanation[] = mappedAssignments.map((ass) => ({
      schedule_id: ass.schedule_id,
      selected_room_id: ass.room_id || null,
      considered_rooms: payload.rooms.length,
      rejected_rooms: [],
      message: ass.explanation,
    }));

    // 5. Opcional: Persistir la corrida de asignación generada en la Base de Datos para el historial
    const persistResult = await tryPersistProposeRun(payload, {
      assignments: mappedAssignments,
      conflicts: validationResult.conflicts,
      warnings: validationResult.warnings,
      explanations,
      summary: validationResult.summary,
    });

    // 6. Retornar la respuesta final con la estructura solicitada por el usuario
    return NextResponse.json({
      proposal: mappedAssignments,
      validation: {
        is_valid: validationResult.is_valid,
        conflicts: validationResult.conflicts,
        warnings: validationResult.warnings,
      },
      explanations,
      summary: validationResult.summary,
      runId: persistResult.runId,
      persisted: persistResult.persisted,
    });

  } catch (error) {
    console.error("Error al procesar propuesta con Gemini y validador local:", error);
    return NextResponse.json(
      {
        error: "No se pudo generar la propuesta de asignación.",
        detail: error instanceof Error ? error.message : "Error desconocido",
      },
      { status: 500 }
    );
  }
}

/**
 * Persiste opcionalmente la corrida de asignación en PostgreSQL para que aparezca en el historial de corridas.
 */
async function tryPersistProposeRun(
  payload: SolvePayload,
  response: SolveResponse
): Promise<{ persisted: boolean; runId?: string; error?: string }> {
  const pool = getDbPool();
  if (!pool || !payload.academic_period_id) {
    return { persisted: false };
  }

  const runId = randomUUID();
  let client: PoolClient | null = null;

  try {
    client = await pool.connect();
    await client.query("BEGIN");
    
    // Insertar en assignment_runs
    await client.query(
      `
        INSERT INTO public.assignment_runs (
          id, institution_id, academic_period_id, status, mode, 
          solver_version, request_payload, response_payload, logs, 
          started_at, finished_at
        )
        VALUES ($1, $2, $3, 'completed', 'semi_automatic', 'gemini-proposer-v1', $4, $5, $6, NOW(), NOW())
      `,
      [
        runId,
        payload.institution_id,
        payload.academic_period_id,
        JSON.stringify(payload),
        JSON.stringify(response),
        JSON.stringify([{ level: "info", message: "Asignación inteligente generada con éxito por la API de Gemini." }]),
      ]
    );

    // Insertar assignments individuales
    for (const assignment of response.assignments) {
      if (!assignment.room_id) continue;
      await client.query(
        `
          INSERT INTO public.assignments (
            id, institution_id, assignment_run_id, schedule_id, 
            group_id, room_id, status, score, explanation, locked_by_user
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'proposed', $7, $8, false)
        `,
        [
          randomUUID(),
          payload.institution_id,
          runId,
          toUuid(assignment.schedule_id),
          toUuid(assignment.group_id),
          toUuid(assignment.room_id),
          assignment.score,
          assignment.explanation,
        ]
      );
    }

    // Insertar conflictos
    for (const conflict of response.conflicts) {
      await client.query(
        `
          INSERT INTO public.assignment_conflicts (
            id, institution_id, assignment_run_id, schedule_id, 
            group_id, room_id, code, severity, message, details
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        `,
        [
          randomUUID(),
          payload.institution_id,
          runId,
          conflict.schedule_id ? toUuid(conflict.schedule_id) : null,
          conflict.group_id ? toUuid(conflict.group_id) : null,
          conflict.room_id ? toUuid(conflict.room_id) : null,
          conflict.code,
          conflict.severity,
          conflict.message,
          JSON.stringify(conflict.details ?? {}),
        ]
      );
    }

    // Insertar advertencias
    for (const warning of response.warnings) {
      await client.query(
        `
          INSERT INTO public.assignment_warnings (
            id, institution_id, assignment_run_id, schedule_id, 
            group_id, room_id, code, severity, message, details
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        `,
        [
          randomUUID(),
          payload.institution_id,
          runId,
          warning.schedule_id ? toUuid(warning.schedule_id) : null,
          warning.group_id ? toUuid(warning.group_id) : null,
          warning.room_id ? toUuid(warning.room_id) : null,
          warning.code,
          warning.severity,
          warning.message,
          JSON.stringify(warning.details ?? {}),
        ]
      );
    }

    await client.query("COMMIT");
    return { persisted: true, runId };
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => undefined);
    }
    return {
      persisted: false,
      error: error instanceof Error ? error.message : "Error desconocido al guardar la corrida.",
    };
  } finally {
    client?.release();
  }
}

function toUuid(id: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return id.toLowerCase();
  }
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, "0");
  return `e0000000-0000-4000-8000-${hex.padEnd(12, "0")}`;
}
