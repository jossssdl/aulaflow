import type { SolvePayload, SolveResponse } from "@aulas/shared";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";

import { getDbPool } from "@/lib/server/db";

type FinalizeRequest = {
  payload: SolvePayload;
  runId?: string | null;
  solverResponse?: SolveResponse | null;
  approvedByUserId?: string | null;
};

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as FinalizeRequest;
    const payload = body.payload;

    if (!payload?.institution_id || !payload.academic_period_id) {
      return NextResponse.json(
        { success: false, error: "La asignacion final no tiene institucion o periodo academico." },
        { status: 400 },
      );
    }

    if (!payload.current_assignments?.length) {
      return NextResponse.json(
        { success: false, error: "No hay asignaciones finales para aprobar." },
        { status: 400 },
      );
    }

    const pool = getDbPool();
    if (!pool) {
      return NextResponse.json({
        success: true,
        persisted: false,
        runId: body.runId ?? `local-final-${Date.now()}`,
        approvedAt: new Date().toISOString(),
        message: "Modo demostracion: la asignacion final quedo aprobada localmente.",
      });
    }

    const runId = isUuid(body.runId ?? "") ? body.runId! : randomUUID();
    const approvedAt = new Date();
    let client: PoolClient | null = null;
    const assignmentsBySchedule = new Map(
      (body.solverResponse?.assignments ?? []).map((assignment) => [assignment.schedule_id, assignment]),
    );

    try {
      client = await pool.connect();
      await client.query("begin");

      const updateResult = await client.query(
        `
          update public.assignment_runs
          set
            status = 'approved',
            approved_at = $3,
            approved_by_user_id = $4,
            response_payload = case
              when $5::jsonb = '{}'::jsonb then response_payload
              else $5::jsonb
            end,
            updated_at = now()
          where institution_id = $1 and id = $2
        `,
        [
          payload.institution_id,
          runId,
          approvedAt,
          body.approvedByUserId ?? null,
          JSON.stringify(body.solverResponse ?? {}),
        ],
      );

      if (updateResult.rowCount === 0) {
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
              finished_at,
              approved_at,
              approved_by_user_id
            )
            values ($1, $2, $3, 'approved', 'semi_automatic', 'manual-final-v0.5', $4, $5, $6, now(), now(), $7, $8)
          `,
          [
            runId,
            payload.institution_id,
            payload.academic_period_id,
            JSON.stringify(payload),
            JSON.stringify(body.solverResponse ?? {}),
            JSON.stringify([{ level: "info", message: "Asignacion final aprobada desde revision visual." }]),
            approvedAt,
            body.approvedByUserId ?? null,
          ],
        );
      }

      for (const assignment of payload.current_assignments) {
        const schedule = payload.schedules.find((item) => item.id === assignment.schedule_id);
        const finalGroupId = assignment.group_id ?? schedule?.group_id;
        if (!schedule || !finalGroupId || !assignment.room_id) {
          continue;
        }

        const solverAssignment = assignmentsBySchedule.get(assignment.schedule_id);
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
            values ($1, $2, $3, $4, $5, $6, 'accepted', $7, $8, true)
            on conflict on constraint assignments_run_schedule_key
            do update set
              room_id = excluded.room_id,
              status = 'accepted',
              score = excluded.score,
              explanation = excluded.explanation,
              locked_by_user = true,
              updated_at = now()
          `,
          [
            randomUUID(),
            payload.institution_id,
            runId,
            toUuid(assignment.schedule_id),
            toUuid(finalGroupId),
            toUuid(assignment.room_id),
            solverAssignment?.score ?? 0,
            solverAssignment?.explanation ?? "Asignacion final aprobada manualmente.",
          ],
        );
      }

      await client.query("commit");

      return NextResponse.json({
        success: true,
        persisted: true,
        runId,
        approvedAt: approvedAt.toISOString(),
      });
    } catch (error) {
      if (client) {
        await client.query("rollback").catch(() => undefined);
      }

      return NextResponse.json({
        success: true,
        persisted: false,
        runId: `local-final-${Date.now()}`,
        approvedAt: approvedAt.toISOString(),
        message: "La asignacion final quedo aprobada localmente, pero no se guardo en Supabase.",
        persistError: error instanceof Error ? error.message : "No se pudo guardar en Supabase.",
      });
    } finally {
      client?.release();
    }
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: "No se pudo aprobar la asignacion final.",
        detail: error instanceof Error ? error.message : "Error desconocido",
      },
      { status: 500 },
    );
  }
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function toUuid(id: string): string {
  if (isUuid(id)) {
    return id.toLowerCase();
  }

  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, "0");
  return `e0000000-0000-4000-8000-${hex.padEnd(12, "0")}`;
}
