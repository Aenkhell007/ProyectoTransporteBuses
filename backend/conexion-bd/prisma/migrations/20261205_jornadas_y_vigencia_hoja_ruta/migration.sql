ALTER TABLE transporte.config_cooperativa
  ADD COLUMN IF NOT EXISTS max_dias_trabajo_continuo integer NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS dias_descanso_obligatorio integer NOT NULL DEFAULT 2;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'config_cooperativa_max_dias_trabajo_chk'
  ) THEN
    ALTER TABLE transporte.config_cooperativa
      ADD CONSTRAINT config_cooperativa_max_dias_trabajo_chk
      CHECK (max_dias_trabajo_continuo BETWEEN 1 AND 30);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'config_cooperativa_dias_descanso_chk'
  ) THEN
    ALTER TABLE transporte.config_cooperativa
      ADD CONSTRAINT config_cooperativa_dias_descanso_chk
      CHECK (dias_descanso_obligatorio BETWEEN 0 AND 14);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS viajes_vigencia_activos_idx
  ON transporte.viajes (cooperativa_id, llegada, salida)
  WHERE estado IN ('BORRADOR', 'PUBLICADO', 'EN_RUTA');

CREATE OR REPLACE FUNCTION transporte.actualizar_reglas_jornada(
  p_cooperativa_id uuid,
  p_max_dias integer,
  p_dias_descanso integer
)
RETURNS TABLE(max_dias_trabajo_continuo integer, dias_descanso_obligatorio integer)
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

  RETURN QUERY
  INSERT INTO transporte.config_cooperativa (
    cooperativa_id,
    max_dias_trabajo_continuo,
    dias_descanso_obligatorio
  )
  VALUES (p_cooperativa_id, p_max_dias, p_dias_descanso)
  ON CONFLICT (cooperativa_id) DO UPDATE
    SET max_dias_trabajo_continuo = EXCLUDED.max_dias_trabajo_continuo,
        dias_descanso_obligatorio = EXCLUDED.dias_descanso_obligatorio,
        version = transporte.config_cooperativa.version + 1,
        updated_at = now()
  RETURNING
    transporte.config_cooperativa.max_dias_trabajo_continuo,
    transporte.config_cooperativa.dias_descanso_obligatorio;
END $function$;

REVOKE ALL ON FUNCTION transporte.actualizar_reglas_jornada(uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transporte.actualizar_reglas_jornada(uuid, integer, integer) TO transporte_runtime;

CREATE OR REPLACE FUNCTION transporte.actualizar_vigencia_viajes(
  p_cooperativa_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v_finalizados integer := 0;
  v_en_ruta integer := 0;
  v_borradores_vencidos integer := 0;
BEGIN
  UPDATE transporte.viajes
  SET estado = 'FINALIZADO',
      updated_at = now()
  WHERE estado IN ('PUBLICADO', 'EN_RUTA')
    AND llegada <= now()
    AND (p_cooperativa_id IS NULL OR cooperativa_id = p_cooperativa_id);
  GET DIAGNOSTICS v_finalizados = ROW_COUNT;

  UPDATE transporte.viajes
  SET estado = 'EN_RUTA',
      updated_at = now()
  WHERE estado = 'PUBLICADO'
    AND salida <= now()
    AND llegada > now()
    AND (p_cooperativa_id IS NULL OR cooperativa_id = p_cooperativa_id);
  GET DIAGNOSTICS v_en_ruta = ROW_COUNT;

  UPDATE transporte.viajes
  SET estado = 'CANCELADO',
      updated_at = now()
  WHERE estado = 'BORRADOR'
    AND salida <= now()
    AND (p_cooperativa_id IS NULL OR cooperativa_id = p_cooperativa_id);
  GET DIAGNOSTICS v_borradores_vencidos = ROW_COUNT;

  RETURN jsonb_build_object(
    'finalizados', v_finalizados,
    'enRuta', v_en_ruta,
    'borradoresVencidos', v_borradores_vencidos
  );
END $function$;

REVOKE ALL ON FUNCTION transporte.actualizar_vigencia_viajes(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION transporte.actualizar_vigencia_viajes(uuid) TO transporte_runtime;

CREATE OR REPLACE FUNCTION transporte.mantener_expiraciones_y_sesiones()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  vid uuid;
  v_reservas integer := 0;
  v_sesiones integer := 0;
  v_tokens integer := 0;
  v_viajes jsonb := '{}'::jsonb;
BEGIN
  FOR vid IN
    SELECT DISTINCT viaje_id
    FROM transporte.reservas
    WHERE estado = 'PENDIENTE' AND expires_at <= now()
    ORDER BY viaje_id
  LOOP
    v_reservas := v_reservas + transporte.expirar_reservas(vid);
  END LOOP;

  v_viajes := transporte.actualizar_vigencia_viajes(NULL);

  DELETE FROM transporte.sesiones
  WHERE expires_at <= now() - interval '7 days'
     OR (revocada_at IS NOT NULL AND revocada_at <= now() - interval '7 days');
  GET DIAGNOSTICS v_sesiones = ROW_COUNT;

  DELETE FROM transporte.tokens_identidad
  WHERE expires_at <= now() - interval '7 days'
     OR (consumido_at IS NOT NULL AND consumido_at <= now() - interval '7 days');
  GET DIAGNOSTICS v_tokens = ROW_COUNT;

  RETURN jsonb_build_object(
    'reservasExpiradas', v_reservas,
    'sesionesEliminadas', v_sesiones,
    'tokensEliminados', v_tokens,
    'viajes', v_viajes
  );
END $function$;
