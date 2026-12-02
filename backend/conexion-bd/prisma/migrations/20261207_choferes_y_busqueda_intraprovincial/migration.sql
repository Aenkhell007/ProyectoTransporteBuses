-- Fase 1: Tripulación titular (1-2 choferes) en buses, segundo conductor en viajes,
-- indisponibilidades de conductor y gestión autónoma de PERSONAL_BUS por cooperativa.
-- Fases 2 y 3: Catálogo intraprovincial y búsqueda flexible por modalidad.

ALTER TABLE transporte.buses
  ADD COLUMN IF NOT EXISTS conductor_principal_id uuid REFERENCES transporte.usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS conductor_secundario_id uuid REFERENCES transporte.usuarios(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'buses_conductores_distintos_chk'
  ) THEN
    ALTER TABLE transporte.buses
      ADD CONSTRAINT buses_conductores_distintos_chk
      CHECK (conductor_principal_id IS NULL OR conductor_secundario_id IS NULL OR conductor_principal_id <> conductor_secundario_id);
  END IF;
END $$;

ALTER TABLE transporte.viajes
  ADD COLUMN IF NOT EXISTS conductor_secundario_id uuid REFERENCES transporte.usuarios(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'viajes_conductores_distintos_chk'
  ) THEN
    ALTER TABLE transporte.viajes
      ADD CONSTRAINT viajes_conductores_distintos_chk
      CHECK (conductor_id IS NULL OR conductor_secundario_id IS NULL OR conductor_id <> conductor_secundario_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS viajes_conductor_salida_idx
  ON transporte.viajes (cooperativa_id, conductor_id, salida)
  WHERE conductor_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS viajes_conductor_sec_salida_idx
  ON transporte.viajes (cooperativa_id, conductor_secundario_id, salida)
  WHERE conductor_secundario_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS transporte.indisponibilidades_conductor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cooperativa_id uuid NOT NULL REFERENCES transporte.cooperativas(id) ON DELETE CASCADE,
  conductor_id uuid NOT NULL REFERENCES transporte.usuarios(id) ON DELETE CASCADE,
  desde timestamptz NOT NULL,
  hasta timestamptz NOT NULL,
  motivo text NOT NULL DEFAULT 'Descanso',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT indisponibilidades_conductor_rango_chk CHECK (hasta > desde)
);

CREATE INDEX IF NOT EXISTS indisponibilidades_conductor_coop_idx
  ON transporte.indisponibilidades_conductor (cooperativa_id, conductor_id, desde, hasta);

ALTER TABLE transporte.indisponibilidades_conductor ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leer ON transporte.indisponibilidades_conductor;
CREATE POLICY leer ON transporte.indisponibilidades_conductor
  FOR SELECT
  USING (transporte.puede('cooperativa.leer', cooperativa_id));

DROP POLICY IF EXISTS modificar ON transporte.indisponibilidades_conductor;
CREATE POLICY modificar ON transporte.indisponibilidades_conductor
  FOR ALL
  USING (
    transporte.puede('operacion.admin', cooperativa_id)
    OR transporte.puede('flota.admin', cooperativa_id)
  )
  WITH CHECK (
    transporte.puede('operacion.admin', cooperativa_id)
    OR transporte.puede('flota.admin', cooperativa_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON transporte.indisponibilidades_conductor TO transporte_runtime;

CREATE OR REPLACE FUNCTION transporte.cooperativa_guardar_chofer(
  p_cooperativa uuid,
  p_id uuid,
  p_datos jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  uid uuid;
  rid uuid;
  v_activo boolean;
  v_email text;
BEGIN
  IF NOT (
    transporte.puede('operacion.admin', p_cooperativa)
    OR transporte.puede('flota.admin', p_cooperativa)
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar choferes en esta cooperativa.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM transporte.cooperativas WHERE id = p_cooperativa AND activa) THEN
    RAISE EXCEPTION 'Cooperativa inválida o inactiva.' USING ERRCODE = 'P0002';
  END IF;

  SELECT id INTO rid FROM transporte.roles WHERE codigo = 'PERSONAL_BUS';
  IF rid IS NULL THEN
    RAISE EXCEPTION 'Rol PERSONAL_BUS no configurado.' USING ERRCODE = 'P0002';
  END IF;

  IF p_id IS NULL THEN
    v_email := lower(trim(p_datos->>'email'));
    SELECT u.id, u.activo INTO uid, v_activo
    FROM transporte.usuarios u
    WHERE lower(u.email) = v_email
    FOR UPDATE;

    IF uid IS NULL THEN
      INSERT INTO transporte.usuarios (nombres, apellidos, tipo_documento, documento, email, telefono, activo)
      VALUES (
        trim(p_datos->>'nombres'),
        trim(p_datos->>'apellidos'),
        p_datos->>'tipoDocumento',
        trim(p_datos->>'documento'),
        v_email,
        nullif(trim(coalesce(p_datos->>'telefono', '')), ''),
        true
      )
      RETURNING id INTO uid;
    ELSIF NOT v_activo THEN
      RAISE EXCEPTION 'El correo pertenece a un usuario inactivo en la plataforma.' USING ERRCODE = 'P0001';
    END IF;

    UPDATE transporte.membresias
    SET activa = true, updated_at = now()
    WHERE cooperativa_id = p_cooperativa
      AND usuario_id = uid
      AND rol_id = rid
      AND oficina_id IS NULL;

    IF NOT FOUND THEN
      INSERT INTO transporte.membresias (cooperativa_id, usuario_id, oficina_id, rol_id, activa)
      VALUES (p_cooperativa, uid, NULL, rid, true);
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
      FROM transporte.membresias m
      WHERE m.cooperativa_id = p_cooperativa AND m.usuario_id = p_id AND m.rol_id = rid
    ) THEN
      RAISE EXCEPTION 'El chofer no pertenece a esta cooperativa.' USING ERRCODE = 'P0002';
    END IF;

    uid := p_id;
    UPDATE transporte.usuarios
    SET nombres = coalesce(nullif(trim(p_datos->>'nombres'), ''), nombres),
        apellidos = coalesce(nullif(trim(p_datos->>'apellidos'), ''), apellidos),
        telefono = nullif(trim(coalesce(p_datos->>'telefono', '')), ''),
        version = version + 1,
        updated_at = now()
    WHERE id = uid;
  END IF;

  RETURN uid;
END
$function$;

CREATE OR REPLACE FUNCTION transporte.cooperativa_toggle_chofer(
  p_cooperativa uuid,
  p_usuario uuid,
  p_activa boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  rid uuid;
BEGIN
  IF NOT (
    transporte.puede('operacion.admin', p_cooperativa)
    OR transporte.puede('flota.admin', p_cooperativa)
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para modificar choferes en esta cooperativa.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO rid FROM transporte.roles WHERE codigo = 'PERSONAL_BUS';
  IF rid IS NULL THEN
    RAISE EXCEPTION 'Rol PERSONAL_BUS no configurado.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT p_activa THEN
    IF EXISTS (
      SELECT 1
      FROM transporte.viajes v
      WHERE v.cooperativa_id = p_cooperativa
        AND v.estado IN ('PUBLICADO', 'EN_RUTA')
        AND v.salida > now()
        AND (v.conductor_id = p_usuario OR v.conductor_secundario_id = p_usuario)
    ) THEN
      RAISE EXCEPTION 'El chofer tiene viajes futuros publicados o en ruta. Reasígnalos antes de desactivarlo.' USING ERRCODE = 'P0001';
    END IF;

    UPDATE transporte.buses
    SET conductor_principal_id = CASE WHEN conductor_principal_id = p_usuario THEN NULL ELSE conductor_principal_id END,
        conductor_secundario_id = CASE WHEN conductor_secundario_id = p_usuario THEN NULL ELSE conductor_secundario_id END,
        updated_at = now()
    WHERE cooperativa_id = p_cooperativa
      AND (conductor_principal_id = p_usuario OR conductor_secundario_id = p_usuario);
  END IF;

  UPDATE transporte.membresias
  SET activa = p_activa,
      version = version + 1,
      updated_at = now()
  WHERE cooperativa_id = p_cooperativa
    AND usuario_id = p_usuario
    AND rol_id = rid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chofer no disponible en esta cooperativa.' USING ERRCODE = 'P0002';
  END IF;
END
$function$;

CREATE OR REPLACE FUNCTION transporte.cooperativa_preparar_invitacion_chofer(
  p_cooperativa uuid,
  p_usuario uuid,
  p_hash text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v_email text;
BEGIN
  IF NOT (
    transporte.puede('operacion.admin', p_cooperativa)
    OR transporte.puede('flota.admin', p_cooperativa)
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para invitar choferes en esta cooperativa.' USING ERRCODE = '42501';
  END IF;

  SELECT u.email INTO v_email
  FROM transporte.usuarios u
  JOIN transporte.membresias m ON m.usuario_id = u.id
  JOIN transporte.roles r ON r.id = m.rol_id
  WHERE u.id = p_usuario
    AND u.activo
    AND m.cooperativa_id = p_cooperativa
    AND m.activa
    AND r.codigo = 'PERSONAL_BUS'
  LIMIT 1;

  IF v_email IS NULL THEN
    RAISE EXCEPTION 'El chofer no está activo en esta cooperativa.' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1 FROM transporte.tokens_identidad
    WHERE usuario_id = p_usuario AND proposito = 'INVITACION' AND created_at > now() - interval '1 minute'
  ) THEN
    RAISE EXCEPTION 'Espera un minuto antes de reenviar la invitación.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE transporte.tokens_identidad
  SET consumido_at = now()
  WHERE usuario_id = p_usuario AND proposito = 'INVITACION' AND consumido_at IS NULL;

  INSERT INTO transporte.tokens_identidad (usuario_id, proposito, token_hash, expires_at)
  VALUES (p_usuario, 'INVITACION', p_hash, now() + interval '1 hour');

  RETURN v_email;
END
$function$;

GRANT EXECUTE ON FUNCTION transporte.cooperativa_guardar_chofer(uuid, uuid, jsonb) TO transporte_runtime;
GRANT EXECUTE ON FUNCTION transporte.cooperativa_toggle_chofer(uuid, uuid, boolean) TO transporte_runtime;
GRANT EXECUTE ON FUNCTION transporte.cooperativa_preparar_invitacion_chofer(uuid, uuid, text) TO transporte_runtime;

-- Fases 2 y 3: Ampliación aditiva de compra_viaje_datos, compra_catalogos y compra_buscar

CREATE OR REPLACE FUNCTION transporte.compra_viaje_datos(p_id uuid, p_origen integer, p_destino integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
  SELECT jsonb_build_object(
    'viaje_id', v.id,
    'cooperativa', co.nombre,
    'cooperativa_id', co.id,
    'cooperativa_logo_url', CASE
      WHEN k.logo_archivo_id IS NOT NULL THEN '/api/publico/cooperativas/' || co.id::text || '/logo'
      ELSE NULL
    END,
    'ambito_operacion', co.ambito_operacion,
    'modalidad', CASE WHEN co.ambito_operacion IN ('URBANA', 'RURAL') THEN 'INTRAPROVINCIAL' ELSE 'INTERPROVINCIAL' END,
    'provincia', coalesce(co.provincia, ci.provincia),
    'tipo_viaje', f.tipo_viaje,
    'paradas_total', (SELECT count(*)::int FROM transporte.ruta_paradas rp WHERE rp.ruta_id = f.ruta_id),
    'salida', v.salida + po.minutos_desde_origen * interval '1 minute',
    'llegada', v.salida + pd.minutos_desde_origen * interval '1 minute',
    'origen_orden', po.orden,
    'destino_orden', pd.orden,
    'origen', jsonb_build_object('orden', po.orden, 'ciudad_id', ci.id, 'ciudad', ci.nombre, 'terminal', to1.nombre),
    'destino', jsonb_build_object('orden', pd.orden, 'ciudad_id', cd.id, 'ciudad', cd.nombre, 'terminal', td.nombre),
    'bus', jsonb_build_object(
      'id', b.id,
      'unidad', b.unidad,
      'placa', b.placa,
      'chasis', b.chasis,
      'carroceria', b.carroceria,
      'grupo', g.nombre,
      'plano_id', v.plano_id,
      'pisos', pl.pisos,
      'foto_url', (
        SELECT '/api/publico/imagenes/' || bf.archivo_id::text
        FROM transporte.bus_fotos bf
        JOIN transporte.archivos af ON af.id = bf.archivo_id
        WHERE bf.bus_id = b.id AND af.categoria = 'FOTO_BUS' AND af.validado_servidor
        ORDER BY bf.orden, bf.created_at, bf.id
        LIMIT 1
      ),
      'carroceria_modelo', null,
      'servicios', coalesce((
        SELECT jsonb_agg(e.codigo ORDER BY e.codigo)
        FROM transporte.bus_equipamiento be
        JOIN transporte.equipamientos e ON e.id = be.equipamiento_id
        WHERE be.bus_id = b.id
      ), '[]'::jsonb)
    ),
    'clases', coalesce((
      SELECT jsonb_agg(DISTINCT cl.codigo)
      FROM transporte.tarifas t
      JOIN transporte.clases_asiento cl ON cl.id = t.clase_id
      WHERE t.frecuencia_id = f.id AND t.grupo_id = b.grupo_id
        AND t.origen_orden = po.orden AND t.destino_orden = pd.orden
        AND t.activa AND t.vigencia @> (v.salida AT TIME ZONE 'America/Guayaquil')::date
    ), '[]'::jsonb),
    'paradas', (
      SELECT jsonb_agg(jsonb_build_object(
        'orden', rp.orden,
        'terminal', te.nombre,
        'ciudad', ct.nombre,
        'hora', v.salida + rp.minutos_desde_origen * interval '1 minute'
      ) ORDER BY rp.orden)
      FROM transporte.ruta_paradas rp
      JOIN transporte.terminales te ON te.id = rp.terminal_id
      JOIN transporte.ciudades ct ON ct.id = te.ciudad_id
      WHERE rp.ruta_id = f.ruta_id
    )
  )
  FROM transporte.viajes v
  JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
  JOIN transporte.buses b ON b.id = v.bus_id
  JOIN transporte.cooperativas co ON co.id = v.cooperativa_id
  LEFT JOIN transporte.config_cooperativa k ON k.cooperativa_id = co.id
  JOIN transporte.grupos_bus g ON g.id = b.grupo_id
  JOIN transporte.planos pl ON pl.id = v.plano_id
  JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id AND po.orden = p_origen
  JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id AND pd.orden = p_destino
  JOIN transporte.terminales to1 ON to1.id = po.terminal_id JOIN transporte.ciudades ci ON ci.id = to1.ciudad_id
  JOIN transporte.terminales td ON td.id = pd.terminal_id JOIN transporte.ciudades cd ON cd.id = td.ciudad_id
  WHERE v.id = p_id;
$function$;

CREATE OR REPLACE FUNCTION transporte.compra_catalogos()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
WITH coops_intra AS (
  SELECT id, nombre, provincia, ambito_operacion
  FROM transporte.cooperativas
  WHERE activa AND ambito_operacion IN ('URBANA', 'RURAL')
),
provincias_intra AS (
  SELECT DISTINCT p FROM (
    SELECT ci.provincia AS p
    FROM transporte.terminales t
    JOIN transporte.ciudades ci ON ci.id = t.ciudad_id
    LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
    WHERE t.activa AND ci.activa
      AND (c.id IS NULL OR c.activa)
      AND (coalesce(t.tipo_punto, 'TERMINAL') <> 'TERMINAL' OR t.cooperativa_id IS NOT NULL)
    UNION
    SELECT co.provincia AS p
    FROM coops_intra co
    WHERE nullif(trim(co.provincia), '') IS NOT NULL
  ) src
  WHERE nullif(trim(p), '') IS NOT NULL
)
SELECT jsonb_build_object(
 'ciudades', coalesce((
   SELECT jsonb_agg(
     jsonb_build_object(
       'id', ci.id,
       'nombre', ci.nombre,
       'provincia', ci.provincia,
       'terminales', coalesce((
         SELECT jsonb_agg(t.nombre ORDER BY t.nombre)
         FROM transporte.terminales t
         WHERE t.ciudad_id = ci.id
           AND t.activa
           AND coalesce(t.tipo_punto, 'TERMINAL') = 'TERMINAL'
           AND t.cooperativa_id IS NULL
       ), '[]'::jsonb),
       'terminales_detalle', coalesce((
         SELECT jsonb_agg(jsonb_build_object('id', t.id, 'nombre', t.nombre) ORDER BY t.nombre)
         FROM transporte.terminales t
         WHERE t.ciudad_id = ci.id
           AND t.activa
           AND coalesce(t.tipo_punto, 'TERMINAL') = 'TERMINAL'
           AND t.cooperativa_id IS NULL
       ), '[]'::jsonb)
     ) ORDER BY ci.nombre
   )
   FROM transporte.ciudades ci
   WHERE ci.activa
     AND EXISTS (
       SELECT 1 FROM transporte.terminales t
       WHERE t.ciudad_id = ci.id
         AND t.activa
         AND coalesce(t.tipo_punto, 'TERMINAL') = 'TERMINAL'
         AND t.cooperativa_id IS NULL
     )
 ), '[]'::jsonb),
 'cooperativas', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre) ORDER BY nombre) FROM transporte.cooperativas WHERE activa), '[]'::jsonb),
 'chasis', coalesce((SELECT jsonb_agg(x.chasis) FROM (SELECT DISTINCT chasis FROM transporte.buses b JOIN transporte.cooperativas c ON c.id = b.cooperativa_id WHERE b.activo AND c.activa ORDER BY chasis) x), '[]'::jsonb),
 'carrocerias', coalesce((SELECT jsonb_agg(x.carroceria) FROM (SELECT DISTINCT carroceria FROM transporte.buses b JOIN transporte.cooperativas c ON c.id = b.cooperativa_id WHERE b.activo AND c.activa ORDER BY carroceria) x), '[]'::jsonb),
 'destinos', coalesce((
   SELECT jsonb_agg(x) FROM (
     SELECT ci.id ciudad_id, ci.nombre, min(t.precio_centavos) tarifa_desde_centavos
     FROM transporte.viajes v
     JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
     JOIN transporte.buses b ON b.id = v.bus_id
     JOIN transporte.cooperativas c ON c.id = v.cooperativa_id
     JOIN transporte.tarifas t ON t.frecuencia_id = f.id AND t.grupo_id = b.grupo_id
     JOIN transporte.ruta_paradas rp ON rp.ruta_id = f.ruta_id AND rp.orden = t.destino_orden
     JOIN transporte.terminales te ON te.id = rp.terminal_id
     JOIN transporte.ciudades ci ON ci.id = te.ciudad_id
     WHERE v.estado = 'PUBLICADO'
       AND v.salida > now()
       AND b.activo AND c.activa AND f.activa AND t.activa AND te.activa AND ci.activa
       AND coalesce(te.tipo_punto, 'TERMINAL') = 'TERMINAL'
       AND te.cooperativa_id IS NULL
       AND t.vigencia @> (v.salida AT TIME ZONE 'America/Guayaquil')::date
     GROUP BY ci.id
     ORDER BY ci.nombre
     LIMIT 10
   ) x
 ), '[]'::jsonb),
 'intraprovincial', jsonb_build_object(
   'provincias', coalesce((SELECT jsonb_agg(p ORDER BY p) FROM provincias_intra), '[]'::jsonb),
   'cooperativas', coalesce((
     SELECT jsonb_agg(jsonb_build_object('id', id, 'nombre', nombre, 'provincia', provincia, 'ambito_operacion', ambito_operacion) ORDER BY nombre)
     FROM coops_intra
   ), '[]'::jsonb),
   'ciudades', coalesce((
     SELECT jsonb_agg(
       jsonb_build_object(
         'id', ci.id,
         'nombre', ci.nombre,
         'provincia', ci.provincia,
         'terminales', coalesce((
           SELECT jsonb_agg(t.nombre ORDER BY t.nombre)
           FROM transporte.terminales t
           LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
           WHERE t.ciudad_id = ci.id
             AND t.activa
             AND (c.id IS NULL OR c.activa)
         ), '[]'::jsonb),
         'terminales_detalle', coalesce((
           SELECT jsonb_agg(
             jsonb_build_object(
               'id', t.id,
               'nombre', t.nombre,
               'tipo_punto', coalesce(t.tipo_punto, 'TERMINAL')
             ) ORDER BY CASE WHEN coalesce(t.tipo_punto, 'TERMINAL') <> 'TERMINAL' THEN 0 ELSE 1 END, t.nombre
           )
           FROM transporte.terminales t
           LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
           WHERE t.ciudad_id = ci.id
             AND t.activa
             AND (c.id IS NULL OR c.activa)
         ), '[]'::jsonb)
       ) ORDER BY ci.provincia, ci.nombre
     )
     FROM transporte.ciudades ci
     WHERE ci.activa
       AND (
         ci.provincia IN (SELECT p FROM provincias_intra)
         OR EXISTS (
           SELECT 1 FROM transporte.terminales t
           WHERE t.ciudad_id = ci.id AND t.activa
             AND (coalesce(t.tipo_punto, 'TERMINAL') <> 'TERMINAL' OR t.cooperativa_id IS NOT NULL)
         )
       )
       AND EXISTS (
         SELECT 1 FROM transporte.terminales t
         LEFT JOIN transporte.cooperativas c ON c.id = t.cooperativa_id
         WHERE t.ciudad_id = ci.id AND t.activa AND (c.id IS NULL OR c.activa)
       )
   ), '[]'::jsonb)
 )
);
$function$;

CREATE OR REPLACE FUNCTION transporte.compra_buscar(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v_modalidad text := upper(coalesce(nullif(trim(p->>'modalidad'), ''), 'INTERPROVINCIAL'));
  v_origen uuid := nullif(trim(coalesce(p->>'origen', '')), '')::uuid;
  v_destino uuid := nullif(trim(coalesce(p->>'destino', '')), '')::uuid;
  v_origen_term uuid := nullif(trim(coalesce(p->>'origen_terminal', '')), '')::uuid;
  v_destino_term uuid := nullif(trim(coalesce(p->>'destino_terminal', '')), '')::uuid;
  v_provincia text := nullif(trim(coalesce(p->>'provincia', '')), '');
  v_fecha date := nullif(trim(coalesce(p->>'fecha', '')), '')::date;
  v_cant integer := greatest(1, least(coalesce(nullif(trim(coalesce(p->>'cantidad', '')), '')::integer, 1), 10));
  v_cursor integer := greatest(0, coalesce(nullif(trim(coalesce(p->>'cursor', '')), '')::integer, 0));
  v_hoy date := (now() AT TIME ZONE 'America/Guayaquil')::date;
  v_desde date;
  v_hasta date;
  v_ventana text;
  v_res jsonb;
BEGIN
  IF v_modalidad <> 'INTRAPROVINCIAL' THEN
    RETURN (
      WITH candidatos AS (
        SELECT
          v.id,
          po.orden o,
          pd.orden d,
          co.nombre coop,
          v.salida + po.minutos_desde_origen * interval '1 minute' salida,
          x.libres,
          tf.precio
        FROM transporte.viajes v
        JOIN transporte.cooperativas co ON co.id = v.cooperativa_id
        JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
        JOIN transporte.buses b ON b.id = v.bus_id
        JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id
        JOIN transporte.terminales tor ON tor.id = po.terminal_id
        JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id
        JOIN transporte.terminales tde ON tde.id = pd.terminal_id
        CROSS JOIN LATERAL (
          SELECT count(*) libres
          FROM transporte.plano_celdas pc
          JOIN transporte.clases_asiento cla ON cla.id = pc.clase_id
          WHERE pc.plano_id = v.plano_id AND pc.tipo = 'ASIENTO' AND pc.activa
            AND (nullif(p->>'clase', '') IS NULL OR cla.codigo = p->>'clase')
            AND NOT EXISTS (
              SELECT 1 FROM transporte.reserva_asientos a
              WHERE a.viaje_id = v.id AND a.asiento_id = pc.id
                AND (a.estado = 'CONFIRMADO' OR (a.estado = 'RETENIDO' AND a.expires_at > now()))
                AND int4range(a.origen_orden, a.destino_orden, '[)') && int4range(least(po.orden, pd.orden), greatest(po.orden, pd.orden), '[)')
            )
        ) x
        CROSS JOIN LATERAL (
          SELECT min(t.precio_centavos) precio
          FROM transporte.tarifas t
          JOIN transporte.clases_asiento cl ON cl.id = t.clase_id
          WHERE t.frecuencia_id = f.id AND t.grupo_id = b.grupo_id
            AND t.origen_orden = po.orden AND t.destino_orden = pd.orden AND t.activa
            AND t.vigencia @> (v.salida AT TIME ZONE 'America/Guayaquil')::date
            AND (nullif(p->>'clase', '') IS NULL OR cl.codigo = p->>'clase')
        ) tf
        WHERE v.estado = 'PUBLICADO'
          AND co.activa AND f.activa AND b.activo
          AND tor.activa AND coalesce(tor.tipo_punto, 'TERMINAL') = 'TERMINAL' AND tor.cooperativa_id IS NULL
          AND tde.activa AND coalesce(tde.tipo_punto, 'TERMINAL') = 'TERMINAL' AND tde.cooperativa_id IS NULL
          AND v.salida >= (((p->>'fecha')::date - interval '1 day')::timestamp AT TIME ZONE 'America/Guayaquil')
          AND v.salida < (((p->>'fecha')::date + interval '2 days')::timestamp AT TIME ZONE 'America/Guayaquil')
          AND (v.salida + po.minutos_desde_origen * interval '1 minute') > now()
          AND ((v.salida + po.minutos_desde_origen * interval '1 minute') AT TIME ZONE 'America/Guayaquil')::date = (p->>'fecha')::date
          AND tor.ciudad_id = (p->>'origen')::uuid
          AND tde.ciudad_id = (p->>'destino')::uuid
          AND (nullif(p->>'origen_terminal', '') IS NULL OR tor.id = (p->>'origen_terminal')::uuid)
          AND (nullif(p->>'destino_terminal', '') IS NULL OR tde.id = (p->>'destino_terminal')::uuid)
          AND po.orden < pd.orden
          AND (
            f.tipo_viaje = 'CON_PARADAS'
            OR (
              po.orden = (SELECT min(orden) FROM transporte.ruta_paradas WHERE ruta_id = f.ruta_id)
              AND pd.orden = (SELECT max(orden) FROM transporte.ruta_paradas WHERE ruta_id = f.ruta_id)
            )
          )
          AND (nullif(p->>'cooperativa', '') IS NULL OR co.id = (p->>'cooperativa')::uuid)
          AND (nullif(p->>'tipo_viaje', '') IS NULL OR f.tipo_viaje = p->>'tipo_viaje')
          AND (nullif(p->>'chasis', '') IS NULL OR b.chasis ILIKE '%' || (p->>'chasis') || '%')
          AND (nullif(p->>'carroceria', '') IS NULL OR b.carroceria ILIKE '%' || (p->>'carroceria') || '%')
          AND x.libres >= (p->>'cantidad')::integer
          AND tf.precio IS NOT NULL
      ),
      filtrados AS (
        SELECT *, row_number() OVER (ORDER BY CASE WHEN p->>'orden' = 'precio' THEN precio END, salida, id, o, d) rn
        FROM candidatos
        WHERE (nullif(p->>'precio_min', '') IS NULL OR precio >= (p->>'precio_min')::bigint)
          AND (nullif(p->>'precio_max', '') IS NULL OR precio <= (p->>'precio_max')::bigint)
          AND (
            nullif(p->>'hora', '') IS NULL OR CASE p->>'hora'
              WHEN 'MADRUGADA' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 6
              WHEN 'MANANA' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 6 AND extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 12
              WHEN 'TARDE' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 12 AND extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 18
              WHEN 'NOCHE' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 18
              ELSE false
            END
          )
      ),
      pagina AS (
        SELECT * FROM filtrados WHERE rn > v_cursor ORDER BY rn LIMIT 12
      )
      SELECT jsonb_build_object(
        'data', coalesce((
          SELECT jsonb_agg(
            transporte.compra_viaje_datos(id, o, d) || jsonb_build_object('plazas_disponibles', libres, 'tarifa_desde_centavos', precio)
            ORDER BY rn
          ) FROM pagina
        ), '[]'::jsonb),
        'next_cursor', CASE WHEN (SELECT max(rn) FROM filtrados) > (SELECT max(rn) FROM pagina) THEN (SELECT max(rn)::text FROM pagina) ELSE NULL END
      )
    );
  END IF;

  -- Modalidad INTRAPROVINCIAL: permite explorar sin origen, destino, fecha ni cantidad obligatorios.
  IF v_fecha IS NOT NULL THEN
    v_desde := v_fecha;
    v_hasta := v_fecha;
    v_ventana := 'EXACTA';
  ELSE
    v_desde := v_hoy;
    v_hasta := v_hoy;
    v_ventana := 'HOY';
  END IF;

  <<buscar_intra>>
  LOOP
    WITH candidatos AS (
      SELECT
        v.id,
        po.orden o,
        pd.orden d,
        co.nombre coop,
        v.salida + po.minutos_desde_origen * interval '1 minute' salida,
        x.libres,
        tf.precio
      FROM transporte.viajes v
      JOIN transporte.cooperativas co ON co.id = v.cooperativa_id
      JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
      JOIN transporte.buses b ON b.id = v.bus_id
      JOIN LATERAL (
        SELECT min(orden) min_orden, max(orden) max_orden
        FROM transporte.ruta_paradas rp_b
        WHERE rp_b.ruta_id = f.ruta_id
      ) bounds ON true
      JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id
      JOIN transporte.terminales tor ON tor.id = po.terminal_id
      JOIN transporte.ciudades cio ON cio.id = tor.ciudad_id
      JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id
      JOIN transporte.terminales tde ON tde.id = pd.terminal_id
      JOIN transporte.ciudades cid ON cid.id = tde.ciudad_id
      CROSS JOIN LATERAL (
        SELECT count(*) libres
        FROM transporte.plano_celdas pc
        JOIN transporte.clases_asiento cla ON cla.id = pc.clase_id
        WHERE pc.plano_id = v.plano_id AND pc.tipo = 'ASIENTO' AND pc.activa
          AND (nullif(p->>'clase', '') IS NULL OR cla.codigo = p->>'clase')
          AND NOT EXISTS (
            SELECT 1 FROM transporte.reserva_asientos a
            WHERE a.viaje_id = v.id AND a.asiento_id = pc.id
              AND (a.estado = 'CONFIRMADO' OR (a.estado = 'RETENIDO' AND a.expires_at > now()))
              AND int4range(a.origen_orden, a.destino_orden, '[)') && int4range(least(po.orden, pd.orden), greatest(po.orden, pd.orden), '[)')
          )
      ) x
      CROSS JOIN LATERAL (
        SELECT min(t.precio_centavos) precio
        FROM transporte.tarifas t
        JOIN transporte.clases_asiento cl ON cl.id = t.clase_id
        WHERE t.frecuencia_id = f.id AND t.grupo_id = b.grupo_id
          AND t.origen_orden = po.orden AND t.destino_orden = pd.orden AND t.activa
          AND t.vigencia @> (v.salida AT TIME ZONE 'America/Guayaquil')::date
          AND (nullif(p->>'clase', '') IS NULL OR cl.codigo = p->>'clase')
      ) tf
      WHERE v.estado = 'PUBLICADO'
        AND co.activa AND f.activa AND b.activo
        AND tor.activa AND (tor.cooperativa_id IS NULL OR tor.cooperativa_id = v.cooperativa_id)
        AND tde.activa AND (tde.cooperativa_id IS NULL OR tde.cooperativa_id = v.cooperativa_id)
        AND (
          co.ambito_operacion IN ('URBANA', 'RURAL')
          OR cio.provincia = cid.provincia
        )
        AND v.salida >= ((v_desde - interval '1 day')::timestamp AT TIME ZONE 'America/Guayaquil')
        AND v.salida < ((v_hasta + interval '2 days')::timestamp AT TIME ZONE 'America/Guayaquil')
        AND (v.salida + po.minutos_desde_origen * interval '1 minute') > now()
        AND ((v.salida + po.minutos_desde_origen * interval '1 minute') AT TIME ZONE 'America/Guayaquil')::date BETWEEN v_desde AND v_hasta
        AND (v_origen IS NULL OR tor.ciudad_id = v_origen)
        AND (v_destino IS NULL OR tde.ciudad_id = v_destino)
        AND (v_origen_term IS NULL OR tor.id = v_origen_term)
        AND (v_destino_term IS NULL OR tde.id = v_destino_term)
        AND (
          v_provincia IS NULL
          OR lower(coalesce(co.provincia, cio.provincia)) = lower(v_provincia)
          OR lower(cio.provincia) = lower(v_provincia)
          OR lower(cid.provincia) = lower(v_provincia)
        )
        AND po.orden < pd.orden
        AND (
          CASE
            WHEN v_origen IS NULL AND v_origen_term IS NULL AND v_destino IS NULL AND v_destino_term IS NULL THEN
              po.orden = bounds.min_orden AND pd.orden = bounds.max_orden
            WHEN (v_origen IS NOT NULL OR v_origen_term IS NOT NULL) AND v_destino IS NULL AND v_destino_term IS NULL THEN
              (f.tipo_viaje = 'CON_PARADAS' OR po.orden = bounds.min_orden) AND pd.orden = bounds.max_orden
            WHEN v_origen IS NULL AND v_origen_term IS NULL AND (v_destino IS NOT NULL OR v_destino_term IS NOT NULL) THEN
              po.orden = bounds.min_orden AND (f.tipo_viaje = 'CON_PARADAS' OR pd.orden = bounds.max_orden)
            ELSE
              f.tipo_viaje = 'CON_PARADAS' OR (po.orden = bounds.min_orden AND pd.orden = bounds.max_orden)
          END
        )
        AND (nullif(p->>'cooperativa', '') IS NULL OR co.id = (p->>'cooperativa')::uuid)
        AND (nullif(p->>'tipo_viaje', '') IS NULL OR f.tipo_viaje = p->>'tipo_viaje')
        AND (nullif(p->>'chasis', '') IS NULL OR b.chasis ILIKE '%' || (p->>'chasis') || '%')
        AND (nullif(p->>'carroceria', '') IS NULL OR b.carroceria ILIKE '%' || (p->>'carroceria') || '%')
        AND x.libres >= v_cant
        AND tf.precio IS NOT NULL
    ),
    filtrados AS (
      SELECT *, row_number() OVER (ORDER BY CASE WHEN p->>'orden' = 'precio' THEN precio END, salida, id, o, d) rn
      FROM candidatos
      WHERE (nullif(p->>'precio_min', '') IS NULL OR precio >= (p->>'precio_min')::bigint)
        AND (nullif(p->>'precio_max', '') IS NULL OR precio <= (p->>'precio_max')::bigint)
        AND (
          nullif(p->>'hora', '') IS NULL OR CASE p->>'hora'
            WHEN 'MADRUGADA' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 6
            WHEN 'MANANA' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 6 AND extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 12
            WHEN 'TARDE' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 12 AND extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') < 18
            WHEN 'NOCHE' THEN extract(hour FROM salida AT TIME ZONE 'America/Guayaquil') >= 18
            ELSE false
          END
        )
    ),
    pagina AS (
      SELECT * FROM filtrados WHERE rn > v_cursor ORDER BY rn LIMIT 12
    )
    SELECT jsonb_build_object(
      'data', coalesce((
        SELECT jsonb_agg(
          transporte.compra_viaje_datos(id, o, d) || jsonb_build_object('plazas_disponibles', libres, 'tarifa_desde_centavos', precio)
          ORDER BY rn
        ) FROM pagina
      ), '[]'::jsonb),
      'next_cursor', CASE WHEN (SELECT max(rn) FROM filtrados) > (SELECT max(rn) FROM pagina) THEN (SELECT max(rn)::text FROM pagina) ELSE NULL END,
      'ventana_fecha', v_ventana,
      'fecha_referencia', v_desde::text
    ) INTO v_res;

    IF v_fecha IS NULL AND v_ventana = 'HOY' AND v_cursor = 0 AND jsonb_array_length(v_res->'data') = 0 THEN
      v_desde := v_hoy;
      v_hasta := v_hoy + 7;
      v_ventana := 'PROXIMOS';
      CONTINUE buscar_intra;
    END IF;

    EXIT buscar_intra;
  END LOOP buscar_intra;

  RETURN v_res;
END
$function$;

CREATE OR REPLACE FUNCTION transporte.usuario_visible(p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
  SELECT p_id = transporte.actor()
    OR transporte.puede('identidad.admin')
    OR EXISTS (
      SELECT 1 FROM transporte.reservas r
      WHERE r.cliente_id = p_id
        AND transporte.puede('cooperativa.leer', r.cooperativa_id, r.oficina_id)
    )
    OR EXISTS (
      SELECT 1
      FROM transporte.membresias m
      JOIN transporte.roles rol ON rol.id = m.rol_id
      WHERE m.usuario_id = p_id
        AND rol.codigo = 'PERSONAL_BUS'
        AND (
          transporte.puede('cooperativa.leer', m.cooperativa_id)
          OR transporte.puede('operacion.admin', m.cooperativa_id)
          OR transporte.puede('flota.admin', m.cooperativa_id)
        )
    );
$function$;
