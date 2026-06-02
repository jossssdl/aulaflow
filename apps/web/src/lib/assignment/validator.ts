import type {
  SolvePayload,
  Assignment,
  Conflict,
  SolverWarning,
  SolveSummary,
  Room,
  Group,
  ScheduleBlock,
  TeacherOperationalConstraint,
  RoomBlock,
  RoomReservation,
  BuildingDistance,
  DayOfWeek,
} from "@aulas/shared";

const TEACHER_PARKING_BUILDING_ID = "teacher_parking";

/**
 * Convierte un formato de hora "HH:MM" a minutos transcurridos desde el inicio del día.
 */
function toMinutes(time: string): number {
  const parts = time.split(":");
  const hours = parseInt(parts[0] || "0", 10);
  const minutes = parseInt(parts[1] || "0", 10);
  return hours * 60 + minutes;
}

/**
 * Verifica si dos bloques de horario se traslapan.
 */
function isOverlapping(
  day1: DayOfWeek,
  start1: string,
  end1: string,
  day2: DayOfWeek,
  start2: string,
  end2: string
): boolean {
  if (day1 !== day2) return false;
  const s1 = toMinutes(start1);
  const e1 = toMinutes(end1);
  const s2 = toMinutes(start2);
  const e2 = toMinutes(end2);
  return Math.max(s1, s2) < Math.min(e1, e2);
}

/**
 * Valida un rango de hora HH:MM y el día.
 */
function isTimeRangeValid(start: string, end: string): boolean {
  if (!start || !end) return false;
  const startParts = start.split(":");
  const endParts = end.split(":");
  if (startParts.length < 2 || endParts.length < 2) return false;
  const startH = parseInt(startParts[0]!, 10);
  const startM = parseInt(startParts[1]!, 10);
  const endH = parseInt(endParts[0]!, 10);
  const endM = parseInt(endParts[1]!, 10);

  if (isNaN(startH) || isNaN(startM) || isNaN(endH) || isNaN(endM)) return false;
  if (startH < 0 || startH > 23 || startM < 0 || startM > 59) return false;
  if (endH < 0 || endH > 23 || endM < 0 || endM > 59) return false;

  return startH * 60 + startM < endH * 60 + endM;
}

/**
 * Calcula la distancia entre dos edificios usando la matriz del payload.
 */
function getDistanceBetween(
  fromBuilding: string,
  toBuilding: string,
  distances: BuildingDistance[]
): number | null {
  if (fromBuilding === toBuilding) return 0;
  for (const d of distances) {
    const direct = d.from_building_id === fromBuilding && d.to_building_id === toBuilding;
    const reverse = d.from_building_id === toBuilding && d.to_building_id === fromBuilding;
    if (direct || reverse) {
      return d.distance_meters;
    }
  }
  return null;
}

/**
 * Retorna la distancia mínima hacia cualquiera de los edificios preferidos.
 */
function getDistanceToAny(
  buildingId: string,
  preferredBuildings: string[],
  distances: BuildingDistance[]
): number | null {
  const matches = preferredBuildings
    .map((pref) => getDistanceBetween(buildingId, pref, distances))
    .filter((dist): dist is number => dist !== null);
  return matches.length > 0 ? Math.min(...matches) : null;
}

/**
 * Valida de forma determinista la propuesta de asignación de aulas.
 * No utiliza llamadas a inteligencia artificial y puede ejecutarse tanto en backend como frontend.
 */
export function validateAssignments(
  payload: SolvePayload,
  assignments: Assignment[]
): {
  is_valid: boolean;
  conflicts: Conflict[];
  warnings: SolverWarning[];
  summary: SolveSummary;
} {
  const conflicts: Conflict[] = [];
  const warnings: SolverWarning[] = [];

  const roomsById = new Map<string, Room>(payload.rooms.map((r) => [r.id, r]));
  const groupsById = new Map<string, Group>(payload.groups.map((g) => [g.id, g]));
  const schedulesById = new Map<string, ScheduleBlock>(payload.schedules.map((s) => [s.id, s]));

  const teacherConstraintsById = new Map<string, TeacherOperationalConstraint>(
    (payload.teacher_constraints || []).concat(payload.constraints?.teacher_constraints || []).map((c) => [c.teacher_id, c])
  );

  const roomBlocks = (payload.room_blocks || []).concat(payload.constraints?.room_blocks || []);
  const roomReservations = (payload.room_reservations || []).concat(payload.constraints?.room_reservations || []);
  const buildingDistances = (payload.building_distances || []).concat(payload.constraints?.building_distances || []);

  const wasteRatioWarning = payload.constraints?.capacity_waste_warning_ratio ?? 0.45;
  const largeRoomWasteRatio = payload.constraints?.large_room_waste_ratio ?? 0.72;
  const defaultMaxTransfer = payload.constraints?.default_max_transfer_distance_meters ?? 350;

  // Seguimiento de cohortes (programa, semestre) -> primer edificio asignado
  const cohortBuildings = new Map<string, string>();

  // 1. Validar horarios inválidos en la base del payload
  for (const schedule of payload.schedules) {
    if (!isTimeRangeValid(schedule.start_time, schedule.end_time)) {
      conflicts.push({
        code: "invalid_schedule_time",
        severity: "hard",
        schedule_id: schedule.id,
        group_id: schedule.group_id,
        message: `El bloque de horario de ${schedule.day} (${schedule.start_time} - ${schedule.end_time}) es inválido.`,
      });
    }
  }

  // 2. Agrupar asignaciones ejecutadas en tiempo de ejecución para validar duplicados
  // Mapeos para verificar traslapes
  // schedule_id -> asignación
  const assignmentsMap = new Map<string, Assignment>();
  for (const item of assignments) {
    assignmentsMap.set(item.schedule_id, item);
  }

  // Validaciones individuales por asignación
  for (const assignment of assignments) {
    const schedule = schedulesById.get(assignment.schedule_id);
    const group = groupsById.get(assignment.group_id);

    if (!schedule) {
      conflicts.push({
        code: "unknown_schedule",
        severity: "hard",
        schedule_id: assignment.schedule_id,
        room_id: assignment.room_id,
        message: `La asignación referencia un horario que no existe en el payload.`,
      });
      continue;
    }

    // Si no tiene aula asignada ("Sin aula"), se omite la validación de capacidad/colisión
    if (!assignment.room_id) {
      continue;
    }

    const room = roomsById.get(assignment.room_id);
    if (!room) {
      conflicts.push({
        code: "unknown_room",
        severity: "hard",
        schedule_id: assignment.schedule_id,
        group_id: assignment.group_id,
        room_id: assignment.room_id,
        message: `La asignación apunta a un aula inexistente o inactiva.`,
      });
      continue;
    }

    if (!group) {
      conflicts.push({
        code: "unknown_group",
        severity: "hard",
        schedule_id: assignment.schedule_id,
        room_id: assignment.room_id,
        message: `La asignación hace referencia a un grupo inexistente.`,
      });
      continue;
    }

    // A. Validar capacidad suficiente del aula
    const requiredSize = schedule.expected_students ?? group.size;
    if (room.capacity < requiredSize) {
      conflicts.push({
        code: "capacity_required",
        severity: "hard",
        schedule_id: schedule.id,
        group_id: group.id,
        room_id: room.id,
        message: `El grupo ${group.name} tiene ${requiredSize} alumnos, pero ${room.name} tiene capacidad de ${room.capacity}.`,
        details: { group_size: requiredSize, room_capacity: room.capacity },
      });
    }

    // B. Reservas y tipos especiales de aulas
    const requiredRoomType = schedule.required_room_type || group.required_room_type;
    const roomTypesSupported = new Set([room.room_type, ...(room.compatible_room_types || [])]);

    // Comprobar si el grupo requiere aula especial y si el aula es compatible
    if (requiredRoomType && !roomTypesSupported.has(requiredRoomType)) {
      conflicts.push({
        code: "room_type_required",
        severity: "hard",
        schedule_id: schedule.id,
        group_id: group.id,
        room_id: room.id,
        message: `El grupo ${group.name} requiere un aula de tipo ${requiredRoomType}, pero ${room.name} es de tipo ${room.room_type}.`,
        details: { required_room_type: requiredRoomType, room_type: room.room_type },
      });
    }

    // Comprobar si el aula está reservada de forma general para un tipo especial
    if (room.reserved_for_room_types && room.reserved_for_room_types.length > 0) {
      if (!requiredRoomType || !room.reserved_for_room_types.includes(requiredRoomType)) {
        conflicts.push({
          code: "reservation_mismatch",
          severity: "hard",
          schedule_id: schedule.id,
          group_id: group.id,
          room_id: room.id,
          message: `El aula ${room.name} está reservada exclusivamente para tipos: ${room.reserved_for_room_types.join(", ")}.`,
          details: { reserved_for_room_types: room.reserved_for_room_types },
        });
      }
    }

    // Reservas horarias específicas
    for (const res of roomReservations) {
      if (res.room_id !== room.id) continue;
      if (res.day === schedule.day && isOverlapping(schedule.day, schedule.start_time, schedule.end_time, res.day, res.start_time, res.end_time)) {
        const allowedByType = requiredRoomType && res.reserved_for_room_types?.includes(requiredRoomType);
        const allowedByProgram = group.program_id && res.reserved_for_program_ids?.includes(group.program_id);
        if (!allowedByType && !allowedByProgram) {
          conflicts.push({
            code: "reservation_mismatch",
            severity: "hard",
            schedule_id: schedule.id,
            group_id: group.id,
            room_id: room.id,
            message: `El aula ${room.name} está reservada en ese horario para programas específicos o tipos especiales.`,
            details: { reserved_for_room_types: res.reserved_for_room_types, reserved_for_program_ids: res.reserved_for_program_ids },
          });
        }
      }
    }

    // C. Bloqueos de aula
    for (const block of roomBlocks) {
      if (block.room_id !== room.id || !block.is_active) continue;
      const periodMatches = !block.academic_period_id || block.academic_period_id === payload.academic_period_id || block.academic_period_id === schedule.academic_period_id;
      if (periodMatches && block.day === schedule.day && isOverlapping(schedule.day, schedule.start_time, schedule.end_time, block.day, block.start_time, block.end_time)) {
        conflicts.push({
          code: "room_blocked",
          severity: "hard",
          schedule_id: schedule.id,
          group_id: group.id,
          room_id: room.id,
          message: `No se puede usar ${room.name} porque está bloqueada${block.reason ? ` por: ${block.reason}` : ""}.`,
          details: { reason: block.reason },
        });
      }
    }

    // D. Características requeridas (features)
    const requiredFeatures = new Set([
      ...(group.required_features || []),
      ...(schedule.required_features || []),
    ]);
    const roomFeatures = new Set(room.features || []);
    const missingFeatures: string[] = [];
    for (const feat of requiredFeatures) {
      if (!roomFeatures.has(feat)) {
        missingFeatures.push(feat);
      }
    }
    if (missingFeatures.length > 0) {
      conflicts.push({
        code: "required_features",
        severity: "hard",
        schedule_id: schedule.id,
        group_id: group.id,
        room_id: room.id,
        message: `${room.name} no cuenta con las características requeridas por el grupo: ${missingFeatures.join(", ")}.`,
        details: { missing_features: missingFeatures },
      });
    }

    // E. Restricciones del Profesor
    if (schedule.teacher_id) {
      const constraint = teacherConstraintsById.get(schedule.teacher_id);
      if (constraint) {
        if (constraint.requires_ground_floor && room.floor > 0) {
          conflicts.push({
            code: "teacher_requires_ground_floor",
            severity: "hard",
            schedule_id: schedule.id,
            group_id: group.id,
            room_id: room.id,
            message: `El profesor requiere planta baja y ${room.name} está en el piso ${room.floor}.`,
            details: { room_floor: room.floor },
          });
        }

        if (constraint.requires_elevator && room.floor > 0 && !room.has_elevator_access) {
          conflicts.push({
            code: "teacher_requires_elevator",
            severity: "hard",
            schedule_id: schedule.id,
            group_id: group.id,
            room_id: room.id,
            message: `El profesor requiere elevador y ${room.name} no cuenta con acceso por elevador.`,
            details: { room_floor: room.floor },
          });
        }

        const missingTeacherFeatures: string[] = [];
        const requiredTeacherFeatures = constraint.required_room_features || [];
        for (const feat of requiredTeacherFeatures) {
          if (!roomFeatures.has(feat)) {
            missingTeacherFeatures.push(feat);
          }
        }
        if (missingTeacherFeatures.length > 0) {
          conflicts.push({
            code: "teacher_required_room_features",
            severity: "hard",
            schedule_id: schedule.id,
            group_id: group.id,
            room_id: room.id,
            message: `${room.name} no cumple las características operativas del profesor: ${missingTeacherFeatures.join(", ")}.`,
            details: { missing_features: missingTeacherFeatures },
          });
        }
      }
    }

    // F. Traslapes de Aula (Room Time Conflicts)
    for (const other of assignments) {
      if (other.schedule_id === assignment.schedule_id) continue;
      if (other.room_id !== assignment.room_id) continue;

      const otherSchedule = schedulesById.get(other.schedule_id);
      if (otherSchedule && isOverlapping(schedule.day, schedule.start_time, schedule.end_time, otherSchedule.day, otherSchedule.start_time, otherSchedule.end_time)) {
        const otherGroup = groupsById.get(other.group_id);
        conflicts.push({
          code: "room_time_conflict",
          severity: "hard",
          schedule_id: schedule.id,
          group_id: group.id,
          room_id: room.id,
          message: `${room.name} ya está asignada al grupo ${otherGroup?.name || other.group_id} en un horario que se traslapa.`,
          details: { overlapping_schedule_id: other.schedule_id },
        });
      }
    }

    // G. Traslapes de Grupo (Group Time Conflicts)
    for (const other of assignments) {
      if (other.schedule_id === assignment.schedule_id) continue;
      if (other.group_id !== assignment.group_id) continue;

      const otherSchedule = schedulesById.get(other.schedule_id);
      if (otherSchedule && isOverlapping(schedule.day, schedule.start_time, schedule.end_time, otherSchedule.day, otherSchedule.start_time, otherSchedule.end_time)) {
        const otherRoom = roomsById.get(other.room_id);
        conflicts.push({
          code: "group_time_conflict",
          severity: "hard",
          schedule_id: schedule.id,
          group_id: group.id,
          room_id: room.id,
          message: `El grupo ${group.name} ya tiene el aula ${otherRoom?.name || other.room_id} asignada en un horario que se traslapa.`,
          details: { overlapping_schedule_id: other.schedule_id },
        });
      }
    }

    // --- EVALUAR ADVERTENCIAS (PREFERENCIAS) ---
    // H. Desperdicio de capacidad (warnings)
    const wasteRatio = (room.capacity - requiredSize) / room.capacity;
    if (wasteRatio >= wasteRatioWarning) {
      warnings.push({
        code: "capacity_fit",
        severity: "warning",
        schedule_id: schedule.id,
        group_id: group.id,
        room_id: room.id,
        message: `${room.name} cumple capacidad, pero deja ${room.capacity - requiredSize} lugares libres.`,
        details: { room_capacity: room.capacity, group_size: requiredSize, spare_capacity: room.capacity - requiredSize },
      });
    }

    if (wasteRatio >= largeRoomWasteRatio) {
      warnings.push({
        code: "avoid_large_room_waste",
        severity: "warning",
        schedule_id: schedule.id,
        group_id: group.id,
        room_id: room.id,
        message: `Se sugiere revisar ${room.name}: es demasiado grande para el tamaño de ${group.name}.`,
        details: { waste_ratio: parseFloat(wasteRatio.toFixed(2)) },
      });
    }

    // I. Edificio preferido
    const preferredBuildings = schedule.preferred_buildings || group.preferred_buildings || [];
    if (preferredBuildings.length > 0 && !preferredBuildings.includes(room.building_id)) {
      const distance = getDistanceToAny(room.building_id, preferredBuildings, buildingDistances);
      warnings.push({
        code: "nearby_buildings",
        severity: "warning",
        schedule_id: schedule.id,
        group_id: group.id,
        room_id: room.id,
        message: `${room.name} está en el edificio ${room.building_id}, pero no es el edificio preferido del grupo.`,
        details: { selected_building_id: room.building_id, preferred_buildings: preferredBuildings, distance_meters: distance },
      });
    }

    // J. Edificio de Cohorte (consistencia de edificios del mismo programa/semestre)
    if (group.program_id && group.semester) {
      const cohortKey = `${group.program_id}-${group.semester}`;
      if (!cohortBuildings.has(cohortKey)) {
        cohortBuildings.set(cohortKey, room.building_id);
      } else {
        const firstBuilding = cohortBuildings.get(cohortKey)!;
        if (firstBuilding !== room.building_id) {
          // Si difieren los edificios, se puede calcular la distancia
          const distance = getDistanceBetween(firstBuilding, room.building_id, buildingDistances);
          // Opcionalmente generar advertencia si es deseado
        }
      }
    }

    // K. Traslados de profesor en bloques consecutivos
    if (schedule.teacher_id) {
      const constraint = teacherConstraintsById.get(schedule.teacher_id);
      if (constraint && constraint.avoid_long_transfers) {
        const maxDistance = constraint.max_transfer_distance_meters ?? defaultMaxTransfer;
        const parkingDistance = getDistanceBetween(
          TEACHER_PARKING_BUILDING_ID,
          room.building_id,
          buildingDistances,
        );

        if (parkingDistance !== null && parkingDistance > maxDistance) {
          warnings.push({
            code: "teacher_parking_distance",
            severity: "warning",
            schedule_id: schedule.id,
            group_id: group.id,
            room_id: room.id,
            message: `${room.name} queda a ${parkingDistance}m del estacionamiento de maestros; límite operativo ${maxDistance}m.`,
            details: { distance_meters: parkingDistance, max_distance_meters: maxDistance },
          });
        }
        
        for (const other of assignments) {
          if (other.schedule_id === assignment.schedule_id) continue;
          const otherSchedule = schedulesById.get(other.schedule_id);
          if (!otherSchedule || otherSchedule.teacher_id !== schedule.teacher_id || otherSchedule.day !== schedule.day) continue;

          // Verificar si son bloques contiguos/consecutivos (ej. diferencia de tiempo menor a 120 minutos)
          const gap = Math.min(
            Math.abs(toMinutes(schedule.start_time) - toMinutes(otherSchedule.end_time)),
            Math.abs(toMinutes(otherSchedule.start_time) - toMinutes(schedule.end_time))
          );

          if (gap <= 120 && !isOverlapping(schedule.day, schedule.start_time, schedule.end_time, otherSchedule.day, otherSchedule.start_time, otherSchedule.end_time)) {
            const otherRoom = roomsById.get(other.room_id);
            if (otherRoom) {
              const distance = getDistanceBetween(room.building_id, otherRoom.building_id, buildingDistances);
              if (distance !== null && distance > maxDistance) {
                warnings.push({
                  code: "teacher_transfer",
                  severity: "warning",
                  schedule_id: schedule.id,
                  group_id: group.id,
                  room_id: room.id,
                  message: `${room.name} implica un traslado largo de ${distance}m para el profesor.`,
                  details: { distance_meters: distance, max_distance_meters: maxDistance },
                });
              }
            }
          }
        }
      }
    }
  }

  const uniqueSchedulesAssigned = new Set(assignments.map((a) => a.schedule_id));
  const unassignedCount = payload.schedules.length - uniqueSchedulesAssigned.size;

  // Contar asignaciones conservadas vs generadas
  let currentAssignmentsChecked = 0;
  let currentAssignmentsKept = 0;
  let assignmentsGenerated = 0;
  let alternativesSuggested = 0;

  const currentAssignmentsBySchedule = new Map<string, string>();
  for (const curr of payload.current_assignments || []) {
    currentAssignmentsBySchedule.set(curr.schedule_id, curr.room_id);
  }

  currentAssignmentsChecked = currentAssignmentsBySchedule.size;

  for (const assignment of assignments) {
    const currentRoomId = currentAssignmentsBySchedule.get(assignment.schedule_id);
    if (currentRoomId) {
      if (currentRoomId === assignment.room_id) {
        currentAssignmentsKept++;
      } else {
        alternativesSuggested++;
      }
    } else {
      assignmentsGenerated++;
    }
  }

  const summary: SolveSummary = {
    total_schedules: payload.schedules.length,
    current_assignments_checked: currentAssignmentsChecked,
    current_assignments_kept: currentAssignmentsKept,
    assignments_generated: assignmentsGenerated,
    alternatives_suggested: alternativesSuggested,
    unassigned: unassignedCount,
    conflicts: conflicts.length,
    warnings: warnings.length,
  };

  return {
    is_valid: conflicts.length === 0,
    conflicts,
    warnings,
    summary,
  };
}
