import { getDbPool } from "@/lib/server/db";
import { getServerEnv } from "@/lib/server/env";

const DEFAULT_INSTITUTION_ID = "00000000-0000-0000-0000-000000000001";

export function getActiveInstitutionId(): string {
  return getServerEnv("AULAFLOW_INSTITUTION_ID") ?? DEFAULT_INSTITUTION_ID;
}

/**
 * Devuelve los nombres de aulas registradas para la institución activa.
 * Si no hay base de datos configurada (modo demo), regresa un arreglo vacío
 * para que el análisis de documentos no compare contra un catálogo inventado.
 */
export async function getRegisteredRoomNames(): Promise<string[]> {
  const pool = getDbPool();
  if (!pool) {
    return [];
  }

  const institutionId = getActiveInstitutionId();

  try {
    const result = await pool.query<{ name: string }>(
      `
        select name
        from public.rooms
        where institution_id = $1 and is_active = true
        order by name
      `,
      [institutionId],
    );
    return result.rows.map((row) => row.name).filter(Boolean);
  } catch (error) {
    console.warn("No se pudieron cargar las aulas registradas", error);
    return [];
  }
}
