import type { SolvePayload, TeacherOperationalConstraint } from "@aulas/shared";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";

import { getDbPool } from "@/lib/server/db";

const DEFAULT_INSTITUTION_ID = "00000000-0000-0000-0000-000000000001";
const DEFAULT_ACADEMIC_PERIOD_ID = "21000000-0000-0000-0000-000000000001";

const BUILDING_MAP: Record<string, string> = {
  building_a: "20000000-0000-0000-0000-00000000000a",
  building_b: "20000000-0000-0000-0000-00000000000b",
  building_c: "20000000-0000-0000-0000-00000000000c",
  building_imported: "20000000-0000-0000-0000-00000000000a",
};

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

function getTeacherConstraints(payload: SolvePayload) {
  return new Map<string, TeacherOperationalConstraint>(
    [
      ...(payload.teacher_constraints ?? []),
      ...(payload.constraints?.teacher_constraints ?? []),
    ].map((constraint) => [constraint.teacher_id, constraint]),
  );
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as SolvePayload;
    const pool = getDbPool();

    if (!pool) {
      return NextResponse.json({
        success: true,
        persisted: false,
        message: "Modo de demostracion: los datos se guardaron localmente en el navegador.",
      });
    }

    let client: PoolClient | null = null;
    const approvedAt = new Date().toISOString();

    try {
      client = await pool.connect();
      await client.query("BEGIN");

      const institutionId = payload.institution_id || DEFAULT_INSTITUTION_ID;
      const academicPeriodId = payload.academic_period_id || DEFAULT_ACADEMIC_PERIOD_ID;

      for (const room of payload.rooms) {
        const roomId = toUuid(room.id);
        const rawBuilding = room.building_id || "building_imported";
        const buildingId = BUILDING_MAP[rawBuilding] || BUILDING_MAP.building_imported;
        const normalizedCode = room.name.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase();

        await client.query(
          `
          INSERT INTO public.rooms (
            id, institution_id, building_id, name, code, capacity,
            room_type, floor, has_elevator_access, is_active,
            is_reservable, reserved_for_room_types, notes
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
          ON CONFLICT (id) DO UPDATE SET
            capacity = EXCLUDED.capacity,
            room_type = EXCLUDED.room_type,
            updated_at = NOW()
          `,
          [
            roomId,
            institutionId,
            buildingId,
            room.name,
            normalizedCode || room.name,
            room.capacity,
            room.room_type || "normal",
            room.floor || 0,
            room.has_elevator_access ?? true,
            room.is_active ?? true,
            room.is_reservable ?? true,
            room.reserved_for_room_types || [],
            "Aula importada via panel de administracion",
          ],
        );

        // Persistir las características operativas del aula (audio, computo, etc.)
        for (const featureKey of room.features ?? []) {
          if (!featureKey) {
            continue;
          }

          await client.query(
            `
            INSERT INTO public.room_features (
              institution_id, room_id, feature_key, feature_label
            )
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (institution_id, room_id, feature_key) DO UPDATE SET
              feature_label = EXCLUDED.feature_label
            `,
            [institutionId, roomId, featureKey, featureKey],
          );
        }
      }

      for (const group of payload.groups) {
        const groupId = toUuid(group.id);
        const normalizedCode = group.name.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase();

        await client.query(
          `
          INSERT INTO public.groups (
            id, institution_id, academic_period_id, name, code,
            semester, shift, expected_students, required_room_type,
            required_features
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          ON CONFLICT (id) DO UPDATE SET
            expected_students = EXCLUDED.expected_students,
            required_room_type = EXCLUDED.required_room_type,
            updated_at = NOW()
          `,
          [
            groupId,
            institutionId,
            academicPeriodId,
            group.name,
            normalizedCode || group.name,
            group.semester || 1,
            group.shift || "morning",
            group.size || 30,
            group.required_room_type || "normal",
            group.required_features || [],
          ],
        );
      }

      const teacherConstraintsById = getTeacherConstraints(payload);
      const teachersById = new Map((payload.teachers ?? []).map((teacher) => [teacher.id, teacher]));
      for (const teacherId of teacherConstraintsById.keys()) {
        if (!teachersById.has(teacherId)) {
          teachersById.set(teacherId, {
            id: teacherId,
            institution_id: institutionId,
            display_name: teacherId,
            code: teacherId,
            is_active: true,
          });
        }
      }

      for (const teacher of teachersById.values()) {
        const teacherId = toUuid(teacher.id);
        const teacherCode = teacher.code || teacher.display_name.replace(/[^a-zA-Z0-9-]/g, "").toUpperCase();

        await client.query(
          `
          INSERT INTO public.teachers (
            id, institution_id, display_name, code, email, home_building_id, is_active
          )
          VALUES ($1, $2, $3, $4, $5, NULL, $6)
          ON CONFLICT (id) DO UPDATE SET
            display_name = EXCLUDED.display_name,
            code = EXCLUDED.code,
            email = EXCLUDED.email,
            is_active = EXCLUDED.is_active,
            updated_at = NOW()
          `,
          [
            teacherId,
            institutionId,
            teacher.display_name,
            teacherCode || null,
            teacher.email || null,
            teacher.is_active ?? true,
          ],
        );
      }

      for (const constraint of teacherConstraintsById.values()) {
        await client.query(
          `
          INSERT INTO public.teacher_constraints (
            institution_id, teacher_id, requires_ground_floor, requires_elevator,
            avoid_long_transfers, max_transfer_distance_meters, required_room_features, notes
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (institution_id, teacher_id) DO UPDATE SET
            requires_ground_floor = EXCLUDED.requires_ground_floor,
            requires_elevator = EXCLUDED.requires_elevator,
            avoid_long_transfers = EXCLUDED.avoid_long_transfers,
            max_transfer_distance_meters = EXCLUDED.max_transfer_distance_meters,
            required_room_features = EXCLUDED.required_room_features,
            updated_at = NOW()
          `,
          [
            institutionId,
            toUuid(constraint.teacher_id),
            constraint.requires_ground_floor ?? false,
            constraint.requires_elevator ?? false,
            constraint.avoid_long_transfers ?? false,
            constraint.max_transfer_distance_meters ?? null,
            constraint.required_room_features ?? [],
            "Restriccion operativa importada desde AulaFlow.",
          ],
        );
      }

      for (const schedule of payload.schedules) {
        const scheduleId = toUuid(schedule.id);
        const groupId = toUuid(schedule.group_id);
        const teacherId = schedule.teacher_id ? toUuid(schedule.teacher_id) : null;

        await client.query(
          `
          INSERT INTO public.schedules (
            id, institution_id, academic_period_id, group_id, teacher_id,
            course_name, day_of_week, start_time, end_time,
            expected_students, required_room_type, required_features,
            status
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::time, $9::time, $10, $11, $12, 'active')
          ON CONFLICT (id) DO UPDATE SET
            teacher_id = EXCLUDED.teacher_id,
            start_time = EXCLUDED.start_time,
            end_time = EXCLUDED.end_time,
            updated_at = NOW()
          `,
          [
            scheduleId,
            institutionId,
            academicPeriodId,
            groupId,
            teacherId,
            schedule.course_name || "Curso General",
            schedule.day,
            schedule.start_time,
            schedule.end_time,
            schedule.expected_students || null,
            schedule.required_room_type || "normal",
            schedule.required_features || [],
          ],
        );
      }

      const runId = randomUUID();
      await client.query(
        `
        INSERT INTO public.assignment_runs (
          id, institution_id, academic_period_id, status, mode,
          solver_version, request_payload, response_payload, logs,
          started_at, finished_at
        )
        VALUES ($1, $2, $3, 'completed', 'semi_automatic', 'excel-import-v1', $4, $5, $6, NOW(), NOW())
        `,
        [
          runId,
          institutionId,
          academicPeriodId,
          JSON.stringify(payload),
          JSON.stringify({ status: "success", assignments_count: payload.current_assignments?.length ?? 0 }),
          JSON.stringify([{ level: "info", message: "Importacion de datos escolares aprobada exitosamente." }]),
        ],
      );

      if (payload.current_assignments && payload.current_assignments.length > 0) {
        for (const assignment of payload.current_assignments) {
          const assignmentId = randomUUID();
          const scheduleId = toUuid(assignment.schedule_id);
          const groupId = toUuid(assignment.group_id || "");
          const roomId = toUuid(assignment.room_id);

          await client.query(
            `
            INSERT INTO public.assignments (
              id, institution_id, assignment_run_id, schedule_id,
              group_id, room_id, status, score, explanation, locked_by_user
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ON CONFLICT ON CONSTRAINT assignments_run_schedule_key
            DO UPDATE SET room_id = EXCLUDED.room_id, updated_at = NOW()
            `,
            [
              assignmentId,
              institutionId,
              runId,
              scheduleId,
              groupId,
              roomId,
              assignment.status || "proposed",
              2.0,
              "Asignacion importada manualmente por el administrador.",
              assignment.status === "locked",
            ],
          );
        }
      }

      await client.query("COMMIT");

      return NextResponse.json({
        success: true,
        persisted: true,
        runId,
        approvedAt,
        message: "Los datos importados se guardaron exitosamente en la base de datos de AulaFlow.",
      });
    } catch (transactionError) {
      if (client) {
        await client.query("ROLLBACK").catch(() => undefined);
      }

      return NextResponse.json({
        success: true,
        persisted: false,
        runId: `local-import-${Date.now()}`,
        approvedAt,
        message: "La importacion quedo aprobada localmente, pero no se guardo en Supabase.",
        persistError: transactionError instanceof Error ? transactionError.message : "No se pudo guardar en Supabase.",
      });
    } finally {
      client?.release();
    }
  } catch (error) {
    console.error("Error al aprobar importacion:", error);
    return NextResponse.json(
      {
        success: false,
        error: "No se pudo guardar la importacion en la base de datos.",
        detail: error instanceof Error ? error.message : "Error desconocido",
      },
      { status: 500 },
    );
  }
}
