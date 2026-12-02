ALTER TABLE transporte.config_cooperativa
  ADD COLUMN IF NOT EXISTS dias_parada_programada integer NOT NULL DEFAULT 2;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'config_cooperativa_dias_parada_chk'
  ) THEN
    ALTER TABLE transporte.config_cooperativa
      ADD CONSTRAINT config_cooperativa_dias_parada_chk
      CHECK (dias_parada_programada BETWEEN 0 AND 14);
  END IF;
END $$;

DROP FUNCTION IF EXISTS transporte.actualizar_reglas_jornada(uuid, integer, integer);

CREATE OR REPLACE FUNCTION transporte.actualizar_reglas_jornada(
  p_cooperativa_id uuid,
  p_max_dias integer,
  p_dias_descanso integer,
  p_dias_parada integer DEFAULT 2
)
RETURNS TABLE(
  max_dias_trabajo_continuo integer,
  dias_descanso_obligatorio integer,
  dias_parada_programada integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
BEGIN
  IF NOT (
    transporte.puede('operacion.admin', p_cooperativa_id)
    OR transporte.puede('config.admin', p_cooperativa_id)
  ) THEN
    RAISE EXCEPTION 'Sin permiso para configurar reglas de jornada.' USING ERRCODE = '42501';
  END IF;

  IF p_max_dias IS NULL OR p_max_dias < 1 OR p_max_dias > 30 THEN
    RAISE EXCEPTION 'Los días máximos de trabajo continuo deben estar entre 1 y 30.' USING ERRCODE = '22023';
  END IF;

  IF p_dias_descanso IS NULL OR p_dias_descanso < 0 OR p_dias_descanso > 14 THEN
    RAISE EXCEPTION 'Los días de descanso obligatorio deben estar entre 0 y 14.' USING ERRCODE = '22023';
  END IF;

  IF p_dias_parada IS NULL OR p_dias_parada < 0 OR p_dias_parada > 14 THEN
    RAISE EXCEPTION 'Los días de parada programada deben estar entre 0 y 14.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  INSERT INTO transporte.config_cooperativa (
    cooperativa_id,
    max_dias_trabajo_continuo,
    dias_descanso_obligatorio,
    dias_parada_programada
  )
  VALUES (p_cooperativa_id, p_max_dias, p_dias_descanso, p_dias_parada)
  ON CONFLICT (cooperativa_id) DO UPDATE
    SET max_dias_trabajo_continuo = EXCLUDED.max_dias_trabajo_continuo,
        dias_descanso_obligatorio = EXCLUDED.dias_descanso_obligatorio,
        dias_parada_programada = EXCLUDED.dias_parada_programada,
        version = transporte.config_cooperativa.version + 1,
        updated_at = now()
  RETURNING
    transporte.config_cooperativa.max_dias_trabajo_continuo,
    transporte.config_cooperativa.dias_descanso_obligatorio,
    transporte.config_cooperativa.dias_parada_programada;
END $function$;

REVOKE ALL ON FUNCTION transporte.actualizar_reglas_jornada(uuid, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transporte.actualizar_reglas_jornada(uuid, integer, integer, integer) TO transporte_runtime;
