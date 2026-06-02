import { type SolvePayload, type SolveResponse, type Assignment, type Explanation } from "@aulas/shared";
import { NextResponse } from "next/server";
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
        { error: "Falta configurar GEMINI_API_KEY en el servidor." },
        { status: 500 }
      );
    }
    const model = getServerEnv("GEMINI_MODEL") || "gemini-2.5-flash";

    // 1. Proponer con Gemini
    const geminiResult = await proposeAssignmentsWithGemini({
      payload,
      apiKey,
      model,
    });

    // 2. Mapear propuesta a Assignment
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

    // 3. Validar con TS determinista
    const validationResult = validateAssignments(payload, mappedAssignments);

    for (const ass of mappedAssignments) {
      ass.warnings = validationResult.warnings
        .filter((w) => w.schedule_id === ass.schedule_id)
        .map((w) => w.code);
    }

    // 4. Mapear explicaciones
    const explanations: Explanation[] = mappedAssignments.map((ass) => ({
      schedule_id: ass.schedule_id,
      selected_room_id: ass.room_id || null,
      considered_rooms: payload.rooms.length,
      rejected_rooms: [],
      message: ass.explanation,
    }));

    const solveResponse: SolveResponse = {
      assignments: mappedAssignments,
      conflicts: validationResult.conflicts,
      warnings: validationResult.warnings,
      explanations,
      summary: validationResult.summary,
    };

    return NextResponse.json(solveResponse);
  } catch (error) {
    console.error("Error al procesar asignaciones en /api/assignments/run:", error);
    return NextResponse.json(
      {
        error: "No se pudo generar la asignación con Gemini.",
        detail: error instanceof Error ? error.message : "Error desconocido",
      },
      { status: 500 }
    );
  }
}
