-- Tablas que el solver/validador esperan pero que no existían en el esquema inicial.
-- building_distances: matriz operativa de distancias entre edificios (y estacionamiento de maestros).
-- room_reservations: reservas horarias de aulas para tipos de clase o programas específicos.

create table public.building_distances (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  from_building_id uuid not null,
  to_building_id uuid not null,
  distance_meters integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint building_distances_institution_id_id_key unique (institution_id, id),
  constraint building_distances_pair_key unique (institution_id, from_building_id, to_building_id),
  constraint building_distances_from_fk foreign key (institution_id, from_building_id)
    references public.buildings (institution_id, id) on delete cascade,
  constraint building_distances_to_fk foreign key (institution_id, to_building_id)
    references public.buildings (institution_id, id) on delete cascade,
  constraint building_distances_distance_check check (distance_meters >= 0),
  constraint building_distances_distinct_check check (from_building_id <> to_building_id)
);

create table public.room_reservations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null,
  room_id uuid not null,
  academic_period_id uuid,
  day_of_week text not null,
  start_time time not null,
  end_time time not null,
  reserved_for_room_types text[] not null default '{}'::text[],
  reserved_for_program_ids uuid[] not null default '{}'::uuid[],
  note text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint room_reservations_institution_id_id_key unique (institution_id, id),
  constraint room_reservations_room_fk foreign key (institution_id, room_id)
    references public.rooms (institution_id, id) on delete cascade,
  constraint room_reservations_period_fk foreign key (institution_id, academic_period_id)
    references public.academic_periods (institution_id, id) on delete cascade,
  constraint room_reservations_day_of_week_check check (
    day_of_week in ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')
  ),
  constraint room_reservations_time_check check (end_time > start_time)
);

create index building_distances_institution_idx on public.building_distances (institution_id);
create index room_reservations_institution_room_idx on public.room_reservations (
  institution_id,
  room_id,
  day_of_week,
  start_time,
  end_time
);

create trigger set_building_distances_updated_at
before update on public.building_distances
for each row execute function public.set_updated_at();

create trigger set_room_reservations_updated_at
before update on public.room_reservations
for each row execute function public.set_updated_at();

comment on table public.building_distances is
  'Distancias operativas entre edificios en metros. Usa el id "teacher_parking" lógico via building dedicado para estacionamiento de maestros.';

comment on table public.room_reservations is
  'Reservas horarias de aulas para tipos de clase o programas específicos.';
