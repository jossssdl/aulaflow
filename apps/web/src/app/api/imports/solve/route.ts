import type { SolvePayload, SolveResponse } from "@aulas/shared";
import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import { getDbPool } from "@/lib/server/db";
import { getServerEnv } from "@/lib/server/env";

const DEFAULT_SOLVER_URL = "http://127.0.0.1:8000";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const payload = (await request.json()) as SolvePayload;
  const solverUrl = getServerEnv("SOLVER_API_URL") ?? DEFAULT_SOLVER_URL;

  try {
    const response = await fetch(`${solverUrl}/solve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
    const data = (await response.json()) as SolveResponse | { detail?: unknown };

    if (!response.ok) {
      return NextResponse.json(
        {
          error: "El solver rechazo los datos importados.",
          detail: data,
        },
        { status: response.status },
      );
    }

    const solverResponse = data as SolveResponse;
    const persistResult = await tryPersistImportedRun(payload, solverResponse);

    return NextResponse.json({
      response: solverResponse,
      persisted: persistResult.persisted,
      runId: persistResult.runId ?? `import-${Date.now()}`,
      persistError: persistResult.error,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: "No se pudo conectar con solver-api.",
        detail: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 502 },
    );
  }
}

async function tryPersistImportedRun(
  payload: SolvePayload,
  response: SolveResponse,
): Promise<{ persisted: boolean; runId?: string; error?: string }> {
  const pool = getDbPool();
  if (!pool || !payload.academic_period_id) {
    return { persisted: false };
  }

  const runId = randomUUID();
  let client: PoolClient | null = null;

  try {
    client = await pool.connect();
    await client.query("begin");
    await client.query(
      `
        insert into public.assignment_runs (
          id,
          institution_id,
          academic_period_id,
          status,
          mode,
          solver_version,
          request_payload,
          response_payload,
          logs,
          started_at,
          finished_at
        )
        values ($1, $2, $3, 'completed', 'semi_automatic', 'solver-api-import-v0.4', $4, $5, $6, now(), now())
      `,
      [
        runId,
        payload.institution_id,
        payload.academic_period_id,
        JSON.stringify(payload),
        JSON.stringify(response),
        JSON.stringify([
          {
            level: "info",
            message: "Solver ejecutado desde importacion inteligente.",
          },
        ]),
      ],
    );

    for (const assignment of response.assignments) {
      await client.query(
        `
          insert into public.assignments (
            id,
            institution_id,
            assignment_run_id,
            schedule_id,
            group_id,
            room_id,
            status,
            score,
            explanation,
            locked_by_user
          )
          values ($1, $2, $3, $4, $5, $6, 'proposed', $7, $8, false)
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
        ],
      );
    }

    for (const conflict of response.conflicts) {
      await client.query(
        `
          insert into public.assignment_conflicts (
            id,
            institution_id,
            assignment_run_id,
            schedule_id,
            group_id,
            room_id,
            code,
            severity,
            message,
            details
          )
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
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
        ],
      );
    }

    for (const warning of response.warnings) {
      await client.query(
        `
          insert into public.assignment_warnings (
            id,
            institution_id,
            assignment_run_id,
            schedule_id,
            group_id,
            room_id,
            code,
            severity,
            message,
            details
          )
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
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
        ],
      );
    }

    await client.query("commit");
    return { persisted: true, runId };
  } catch (error) {
    if (client) {
      await client.query("rollback").catch(() => undefined);
    }
    return {
      persisted: false,
      error: error instanceof Error ? error.message : "No se pudo guardar la corrida.",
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
