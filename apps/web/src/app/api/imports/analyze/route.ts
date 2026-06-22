import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import {
  analyzeClassroomImportWithGemini,
  extractSpreadsheetImportContext,
  geminiExtractionToImportParseResult,
  normalizeGeminiModelName,
  summarizeGeminiImport,
  validateImportFile,
} from "@/lib/imports/gemini-extractor";
import { saveImportDraft } from "@/lib/imports/import-draft-store";
import type { ImportSession } from "@/lib/imports/import-types";
import { getRegisteredRoomNames } from "@/lib/server/catalog";
import { getServerEnv } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Sube un archivo PDF, imagen, Excel o CSV." },
        { status: 400 },
      );
    }

    validateImportFile(file.name, file.type, file.size);

    const apiKey = getServerEnv("GEMINI_API_KEY");
    if (!apiKey) {
      return NextResponse.json(
        {
          error: "Falta configurar GEMINI_API_KEY en el backend.",
          fallbackMessage:
            "No se pudo analizar el documento porque Gemini no esta configurado.",
        },
        { status: 500 },
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const model = normalizeGeminiModelName(getServerEnv("GEMINI_MODEL"));
    const spreadsheetContext = await extractSpreadsheetImportContext(file.name, file.type, buffer);
    const [extraction, registeredRoomNames] = await Promise.all([
      analyzeClassroomImportWithGemini({
        fileName: file.name,
        mimeType: file.type,
        data: buffer,
        apiKey,
        model,
      }),
      getRegisteredRoomNames(),
    ]);
    const parseResult = geminiExtractionToImportParseResult({
      extraction,
      spreadsheetContext,
      registeredRoomNames,
    });
    const summary = summarizeGeminiImport(extraction, parseResult);
    const importId = randomUUID();
    const session: ImportSession = {
      id: importId,
      fileName: file.name,
      createdAt: new Date().toISOString(),
      source: "gemini",
      headers: [],
      rawRows: [],
      mapping: {},
      catalogRooms: parseResult.catalogRooms,
      teacherConstraints: parseResult.teacherConstraints,
      buildingAccess: parseResult.buildingAccess,
      coverage: parseResult.coverage,
      editableRows: parseResult.rows,
      issues: parseResult.issues,
      payload: parseResult.payload,
      extraction,
      confidence: extraction.confidence,
      globalIssues: extraction.global_issues,
      normalizationNotes: [
        ...extraction.normalization_notes,
        ...(spreadsheetContext?.notes ?? []),
      ],
    };

    saveImportDraft(session);

    if (!parseResult.rows.length || summary.errors > 0 && summary.groups === 0) {
      return NextResponse.json(
        {
          import_id: importId,
          summary,
          session,
          fallbackMessage:
            "No se pudo detectar una tabla valida. Sube un archivo mas claro o corrige los datos manualmente.",
        },
        { status: 422 },
      );
    }

    return NextResponse.json({
      import_id: importId,
      summary,
      session,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "No se pudo analizar el documento.",
      },
      { status: 500 },
    );
  }
}
