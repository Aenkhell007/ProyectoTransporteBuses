BEGIN;

-- 1A. Caché transaccional de permisos para evitar miles de subconsultas RLS repetidas por petición.
CREATE OR REPLACE FUNCTION transporte.invalidar_cache_permisos()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'transporte'
AS $function$
BEGIN
  PERFORM set_config('app.perm_cache_uid', '', true);
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION transporte.abrir_contexto(p_token_hash text, p_request_id text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'transporte'
AS $function$
DECLARE
  uid uuid;
  v_global text;
  v_coop text;
  v_coop_full text;
BEGIN
  SELECT u.id INTO uid
  FROM transporte.sesiones s
  JOIN transporte.usuarios u ON u.id = s.usuario_id
  WHERE s.token_hash = p_token_hash
    AND s.expires_at > now()
    AND s.revocada_at IS NULL
    AND u.activo
    AND u.email_verificado_at IS NOT NULL;
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Sesion ausente, no activada, revocada o vencida' USING ERRCODE = '28000';
  END IF;

  PERFORM set_config('app.usuario_id', uid::text, true);
  PERFORM set_config('app.request_id', coalesce(p_request_id, ''), true);

  SELECT coalesce('|' || string_agg(DISTINCT p.codigo, '|') || '|', '')
    INTO v_global
  FROM transporte.usuario_roles_globales ur
  JOIN transporte.roles r ON r.id = ur.rol_id
  JOIN transporte.rol_permiso rp ON rp.rol_id = r.id
  JOIN transporte.permisos p ON p.id = rp.permiso_id
  WHERE ur.usuario_id = uid
    AND r.ambito = 'GLOBAL';

  WITH perms_efectivos AS (
    SELECT DISTINCT
      m.cooperativa_id,
      m.oficina_id,
      p.codigo AS permiso
    FROM transporte.membresias m
    JOIN transporte.cooperativas c ON c.id = m.cooperativa_id
    CROSS JOIN transporte.permisos p
    WHERE m.usuario_id = uid
      AND m.activa
      AND c.activa
      AND coalesce(
        (SELECT up.habilitado FROM transporte.usuario_permisos up WHERE up.membresia_id = m.id AND up.permiso_id = p.id),
        EXISTS(SELECT 1 FROM transporte.rol_permiso rp WHERE rp.rol_id = m.rol_id AND rp.permiso_id = p.id)
      )
  ),
  claves AS (
    SELECT '|' || cooperativa_id::text || ':' || coalesce(oficina_id::text, '*') || ':' || permiso || '|' AS k
    FROM perms_efectivos
    UNION
    SELECT '|' || cooperativa_id::text || ':ANY:' || permiso || '|' AS k
    FROM perms_efectivos
  )
  SELECT coalesce(string_agg(k, ''), '') INTO v_coop FROM claves;

  SELECT coalesce('|' || string_agg(DISTINCT m.cooperativa_id::text, '|') || '|', '')
    INTO v_coop_full
  FROM transporte.membresias m
  JOIN transporte.cooperativas c ON c.id = m.cooperativa_id
  WHERE m.usuario_id = uid
    AND m.activa
    AND c.activa
    AND m.oficina_id IS NULL;

  PERFORM set_config('app.perm_global', v_global, true);
  PERFORM set_config('app.perm_coop', v_coop, true);
  PERFORM set_config('app.coop_full', v_coop_full, true);
  PERFORM set_config('app.perm_cache_uid', uid::text, true);
  RETURN uid;
END $function$;

CREATE OR REPLACE FUNCTION transporte.puede(p_permiso text, p_coop uuid DEFAULT NULL::uuid, p_oficina uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v_cache_uid text := current_setting('app.perm_cache_uid', true);
  v_actor text := current_setting('app.usuario_id', true);
  v_global text;
  v_coop text;
BEGIN
  IF p_permiso IS NULL THEN
    RETURN false;
  END IF;

  IF v_cache_uid IS NOT NULL AND v_cache_uid <> '' AND v_cache_uid = v_actor THEN
    v_global := coalesce(current_setting('app.perm_global', true), '');
    IF strpos(v_global, '|' || p_permiso || '|') > 0 THEN
      RETURN true;
    END IF;
    IF p_coop IS NULL THEN
      RETURN false;
    END IF;
    v_coop := coalesce(current_setting('app.perm_coop', true), '');
    IF p_oficina IS NULL THEN
      RETURN strpos(v_coop, '|' || p_coop::text || ':ANY:' || p_permiso || '|') > 0;
    END IF;
    RETURN strpos(v_coop, '|' || p_coop::text || ':*:' || p_permiso || '|') > 0
      OR strpos(v_coop, '|' || p_coop::text || ':' || p_oficina::text || ':' || p_permiso || '|') > 0;
  END IF;

  RETURN EXISTS(
    SELECT 1 FROM transporte.usuarios u WHERE u.id = transporte.actor() AND u.activo
  ) AND (
    EXISTS(
      SELECT 1
      FROM transporte.usuario_roles_globales ur
      JOIN transporte.roles r ON r.id = ur.rol_id
      JOIN transporte.rol_permiso rp ON rp.rol_id = r.id
      JOIN transporte.permisos p ON p.id = rp.permiso_id
      WHERE ur.usuario_id = transporte.actor() AND r.ambito = 'GLOBAL' AND p.codigo = p_permiso
    )
    OR (
      p_coop IS NOT NULL AND EXISTS(
        SELECT 1
        FROM transporte.membresias m
        JOIN transporte.cooperativas c ON c.id = m.cooperativa_id
        JOIN transporte.permisos p ON p.codigo = p_permiso
        WHERE m.usuario_id = transporte.actor()
          AND m.activa
          AND c.activa
          AND m.cooperativa_id = p_coop
          AND (p_oficina IS NULL OR m.oficina_id IS NULL OR m.oficina_id = p_oficina)
          AND coalesce(
            (SELECT up.habilitado FROM transporte.usuario_permisos up WHERE up.membresia_id = m.id AND up.permiso_id = p.id),
            EXISTS(SELECT 1 FROM transporte.rol_permiso rp WHERE rp.rol_id = m.rol_id AND rp.permiso_id = p.id)
          )
      )
    )
  );
END $function$;

CREATE OR REPLACE FUNCTION transporte.puede_en_reserva(p_permiso text, p_coop uuid, p_oficina uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v_cache_uid text := current_setting('app.perm_cache_uid', true);
  v_actor text := current_setting('app.usuario_id', true);
BEGIN
  IF NOT transporte.puede(p_permiso, p_coop, p_oficina) THEN
    RETURN false;
  END IF;
  IF p_oficina IS NOT NULL THEN
    RETURN true;
  END IF;
  IF v_cache_uid IS NOT NULL AND v_cache_uid <> '' AND v_cache_uid = v_actor THEN
    IF strpos(coalesce(current_setting('app.perm_global', true), ''), '|' || p_permiso || '|') > 0 THEN
      RETURN true;
    END IF;
    RETURN p_coop IS NOT NULL
      AND strpos(coalesce(current_setting('app.coop_full', true), ''), '|' || p_coop::text || '|') > 0;
  END IF;
  RETURN transporte.puede(p_permiso)
    OR EXISTS(
      SELECT 1
      FROM transporte.membresias m
      JOIN transporte.cooperativas c ON c.id = m.cooperativa_id
      WHERE m.usuario_id = transporte.actor()
        AND m.activa
        AND c.activa
        AND m.cooperativa_id = p_coop
        AND m.oficina_id IS NULL
    );
END $function$;

DROP TRIGGER IF EXISTS trg_invalidar_cache_permisos_usuarios ON transporte.usuarios;
CREATE TRIGGER trg_invalidar_cache_permisos_usuarios
  AFTER INSERT OR UPDATE OR DELETE ON transporte.usuarios
  FOR EACH STATEMENT EXECUTE FUNCTION transporte.invalidar_cache_permisos();

DROP TRIGGER IF EXISTS trg_invalidar_cache_permisos_globales ON transporte.usuario_roles_globales;
CREATE TRIGGER trg_invalidar_cache_permisos_globales
  AFTER INSERT OR UPDATE OR DELETE ON transporte.usuario_roles_globales
  FOR EACH STATEMENT EXECUTE FUNCTION transporte.invalidar_cache_permisos();

DROP TRIGGER IF EXISTS trg_invalidar_cache_permisos_membresias ON transporte.membresias;
CREATE TRIGGER trg_invalidar_cache_permisos_membresias
  AFTER INSERT OR UPDATE OR DELETE ON transporte.membresias
  FOR EACH STATEMENT EXECUTE FUNCTION transporte.invalidar_cache_permisos();

DROP TRIGGER IF EXISTS trg_invalidar_cache_permisos_usuario_permisos ON transporte.usuario_permisos;
CREATE TRIGGER trg_invalidar_cache_permisos_usuario_permisos
  AFTER INSERT OR UPDATE OR DELETE ON transporte.usuario_permisos
  FOR EACH STATEMENT EXECUTE FUNCTION transporte.invalidar_cache_permisos();

DROP TRIGGER IF EXISTS trg_invalidar_cache_permisos_rol_permiso ON transporte.rol_permiso;
CREATE TRIGGER trg_invalidar_cache_permisos_rol_permiso
  AFTER INSERT OR UPDATE OR DELETE ON transporte.rol_permiso
  FOR EACH STATEMENT EXECUTE FUNCTION transporte.invalidar_cache_permisos();

DROP TRIGGER IF EXISTS trg_invalidar_cache_permisos_cooperativas ON transporte.cooperativas;
CREATE TRIGGER trg_invalidar_cache_permisos_cooperativas
  AFTER INSERT OR UPDATE OR DELETE ON transporte.cooperativas
  FOR EACH STATEMENT EXECUTE FUNCTION transporte.invalidar_cache_permisos();

-- 1B. Procesamiento en segundo plano de comprobantes de imagen a WebP
CREATE TABLE IF NOT EXISTS transporte.comprobante_procesamientos (
  intento_id uuid PRIMARY KEY REFERENCES transporte.intentos_pago(id) ON DELETE CASCADE,
  reserva_id uuid NOT NULL REFERENCES transporte.reservas(id) ON DELETE CASCADE,
  cooperativa_id uuid NOT NULL REFERENCES transporte.cooperativas(id),
  actor_id uuid NOT NULL REFERENCES transporte.usuarios(id),
  estado text NOT NULL CHECK (estado IN ('PROCESANDO', 'LISTO', 'ERROR')),
  nombre_original text NOT NULL,
  mime_original text NOT NULL,
  sha256_original text NOT NULL CHECK (sha256_original ~ '^[0-9a-f]{64}$'),
  referencia text,
  ruta_temporal text,
  error_mensaje text,
  comprobante_id uuid REFERENCES transporte.comprobantes(id) ON DELETE SET NULL,
  intentos integer NOT NULL DEFAULT 1 CHECK (intentos >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS comprobante_procesamientos_reserva_idx
  ON transporte.comprobante_procesamientos USING btree (reserva_id, updated_at DESC);

ALTER TABLE transporte.comprobante_procesamientos ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON transporte.comprobante_procesamientos TO transporte_runtime;

DROP POLICY IF EXISTS propio_o_revision ON transporte.comprobante_procesamientos;
CREATE POLICY propio_o_revision ON transporte.comprobante_procesamientos
  FOR ALL TO transporte_runtime
  USING (transporte.reserva_visible(reserva_id))
  WITH CHECK (transporte.reserva_visible(reserva_id));

CREATE OR REPLACE FUNCTION transporte.registrar_comprobante(p_intento uuid, p_archivo uuid, p_referencia text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  i transporte.intentos_pago;
  r transporte.reservas;
  v transporte.viajes;
  a transporte.archivos;
  cfg transporte.politica_comprobantes;
  c transporte.comprobantes;
  cid uuid;
  v_prorroga integer;
  v_nuevo_expires timestamptz;
  v_mime_permitido boolean;
BEGIN
  SELECT * INTO i FROM transporte.intentos_pago WHERE id = p_intento;
  IF i.id IS NULL THEN
    RAISE EXCEPTION 'Intento no disponible' USING ERRCODE = '42501';
  END IF;
  r := transporte.reserva_autorizada(i.reserva_id);
  SELECT * INTO r FROM transporte.reservas WHERE id = r.id FOR UPDATE;
  SELECT * INTO i FROM transporte.intentos_pago WHERE id = p_intento FOR UPDATE;
  SELECT * INTO v FROM transporte.viajes WHERE id = r.viaje_id;

  SELECT * INTO c FROM transporte.comprobantes WHERE intento_id = i.id;
  IF c.id IS NOT NULL THEN
    IF c.archivo_id <> p_archivo OR c.referencia IS DISTINCT FROM nullif(trim(p_referencia), '') THEN
      RAISE EXCEPTION 'Envio repetido con archivo/referencia distintos';
    END IF;
    RETURN c.id;
  END IF;

  IF r.estado <> 'PENDIENTE' OR r.expires_at <= now() OR i.estado <> 'PENDIENTE'
     OR (SELECT codigo FROM transporte.metodos_pago WHERE id = i.metodo_id) <> 'BANCO' THEN
    RAISE EXCEPTION 'Intento no recibe comprobante';
  END IF;

  SELECT * INTO a
  FROM transporte.archivos
  WHERE id = p_archivo AND propietario_id = transporte.actor() AND cooperativa_id = r.cooperativa_id
    AND categoria = 'COMPROBANTE' AND validado_servidor;
  SELECT * INTO cfg FROM transporte.politica_comprobantes WHERE cooperativa_id = r.cooperativa_id;

  v_mime_permitido := cfg.id IS NOT NULL AND a.id IS NOT NULL AND (
    a.mime = ANY(cfg.mimes)
    OR (
      a.mime = 'image/webp'
      AND (
        'image/webp' = ANY(cfg.mimes)
        OR 'image/jpeg' = ANY(cfg.mimes)
        OR 'image/png' = ANY(cfg.mimes)
      )
    )
  );

  IF NOT v_mime_permitido OR a.bytes > cfg.max_bytes
     OR length(coalesce(p_referencia, '')) > 120
     OR (cfg.referencia_obligatoria AND length(trim(coalesce(p_referencia, ''))) = 0) THEN
    RAISE EXCEPTION 'Archivo o referencia no validos';
  END IF;

  INSERT INTO transporte.comprobantes(cooperativa_id, intento_id, archivo_id, referencia)
  VALUES (r.cooperativa_id, i.id, a.id, nullif(trim(p_referencia), ''))
  RETURNING id INTO cid;

  UPDATE transporte.intentos_pago SET estado = 'EN_REVISION' WHERE id = i.id;

  -- Prórroga de revisión acotada por la hora de salida para evitar vencimiento prematuro en cola
  v_prorroga := greatest(coalesce(cfg.prorroga_revision_minutos, 0), 120);
  IF v.id IS NOT NULL AND v.salida > now() THEN
    v_nuevo_expires := least(v.salida, greatest(r.expires_at, now() + make_interval(mins => v_prorroga)));
    IF v_nuevo_expires > r.expires_at THEN
      UPDATE transporte.reservas SET expires_at = v_nuevo_expires WHERE id = r.id;
      UPDATE transporte.reserva_asientos SET expires_at = v_nuevo_expires WHERE reserva_id = r.id AND estado = 'RETENIDO';
    END IF;
  END IF;

  INSERT INTO transporte.notificaciones(usuario_id, cooperativa_id, tipo, canal, evento_clave, payload)
  VALUES (r.cliente_id, r.cooperativa_id, 'PAGO_EN_REVISION', 'APP', 'comprobante:' || cid, jsonb_build_object('reservaId', r.id));

  RETURN cid;
END $function$;

CREATE OR REPLACE FUNCTION transporte.leer_procesamiento_comprobante(p_intento uuid)
 RETURNS TABLE(
   intento_id uuid,
   reserva_id uuid,
   cooperativa_id uuid,
   actor_id uuid,
   estado text,
   nombre_original text,
   mime_original text,
   sha256_original text,
   referencia text,
   ruta_temporal text,
   comprobante_id uuid
 )
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
  SELECT
    p.intento_id,
    p.reserva_id,
    p.cooperativa_id,
    p.actor_id,
    p.estado,
    p.nombre_original,
    p.mime_original,
    p.sha256_original,
    p.referencia,
    p.ruta_temporal,
    p.comprobante_id
  FROM transporte.comprobante_procesamientos p
  WHERE p.intento_id = p_intento;
$function$;

CREATE OR REPLACE FUNCTION transporte.listar_procesamientos_pendientes()
 RETURNS TABLE(intento_id uuid)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
  SELECT p.intento_id
  FROM transporte.comprobante_procesamientos p
  WHERE p.estado = 'PROCESANDO'
  ORDER BY p.updated_at ASC
  LIMIT 20;
$function$;

CREATE OR REPLACE FUNCTION transporte.completar_comprobante_webp(
  p_intento uuid,
  p_archivo_id uuid,
  p_ruta_privada text,
  p_bytes integer,
  p_sha256 text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  v_proc transporte.comprobante_procesamientos;
  v_existente uuid;
  v_cid uuid;
BEGIN
  SELECT * INTO v_proc
  FROM transporte.comprobante_procesamientos
  WHERE intento_id = p_intento
  FOR UPDATE;

  IF v_proc.intento_id IS NULL THEN
    RAISE EXCEPTION 'Procesamiento de comprobante no encontrado' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_proc.reserva_id::text, 0));

  SELECT c.id INTO v_existente
  FROM transporte.comprobantes c
  WHERE c.intento_id = p_intento;

  IF v_existente IS NOT NULL THEN
    UPDATE transporte.comprobante_procesamientos
    SET estado = 'LISTO',
        comprobante_id = v_existente,
        ruta_temporal = NULL,
        error_mensaje = NULL,
        updated_at = now()
    WHERE intento_id = p_intento;
    RETURN jsonb_build_object('comprobanteId', v_existente, 'yaExistia', true);
  END IF;

  IF v_proc.estado <> 'PROCESANDO' THEN
    RAISE EXCEPTION 'El procesamiento ya no esta activo' USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('app.usuario_id', v_proc.actor_id::text, true);
  PERFORM set_config('app.perm_cache_uid', '', true);

  INSERT INTO transporte.archivos(
    id, propietario_id, cooperativa_id, categoria, ruta_privada, mime, bytes, sha256, validado_servidor
  )
  VALUES (
    p_archivo_id, v_proc.actor_id, v_proc.cooperativa_id, 'COMPROBANTE',
    p_ruta_privada, 'image/webp', p_bytes, p_sha256, true
  );

  v_cid := transporte.registrar_comprobante(p_intento, p_archivo_id, coalesce(v_proc.referencia, ''));

  UPDATE transporte.comprobante_procesamientos
  SET estado = 'LISTO',
      comprobante_id = v_cid,
      ruta_temporal = NULL,
      error_mensaje = NULL,
      updated_at = now()
  WHERE intento_id = p_intento;

  RETURN jsonb_build_object('comprobanteId', v_cid, 'yaExistia', false);
END $function$;

CREATE OR REPLACE FUNCTION transporte.registrar_error_comprobante_webp(p_intento uuid, p_error text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
BEGIN
  UPDATE transporte.comprobante_procesamientos
  SET estado = 'ERROR',
      error_mensaje = left(coalesce(nullif(trim(p_error), ''), 'No se pudo convertir la imagen del comprobante a WebP.'), 300),
      updated_at = now()
  WHERE intento_id = p_intento
    AND estado = 'PROCESANDO';
END $function$;

CREATE OR REPLACE FUNCTION transporte.preparar_procesamiento_comprobante(
  p_intento uuid,
  p_nombre text,
  p_mime text,
  p_sha256 text,
  p_referencia text,
  p_ruta_temporal text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  i transporte.intentos_pago;
  r transporte.reservas;
  v transporte.viajes;
  p transporte.comprobante_procesamientos;
  v_ref text := nullif(trim(coalesce(p_referencia, '')), '');
  v_ruta_anterior text;
  v_nuevo_expires timestamptz;
BEGIN
  SELECT * INTO i FROM transporte.intentos_pago WHERE id = p_intento;
  IF i.id IS NULL THEN
    RAISE EXCEPTION 'Intento no disponible' USING ERRCODE = '42501';
  END IF;
  r := transporte.reserva_autorizada(i.reserva_id);
  SELECT * INTO r FROM transporte.reservas WHERE id = r.id FOR UPDATE;
  SELECT * INTO i FROM transporte.intentos_pago WHERE id = p_intento FOR UPDATE;
  SELECT * INTO v FROM transporte.viajes WHERE id = r.viaje_id;

  IF r.estado <> 'PENDIENTE' OR r.expires_at <= now() OR i.estado <> 'PENDIENTE'
     OR (SELECT codigo FROM transporte.metodos_pago WHERE id = i.metodo_id) <> 'BANCO' THEN
    RAISE EXCEPTION 'Intento no recibe comprobante';
  END IF;

  SELECT * INTO p FROM transporte.comprobante_procesamientos WHERE intento_id = p_intento FOR UPDATE;
  IF p.intento_id IS NOT NULL THEN
    IF p.estado = 'PROCESANDO' THEN
      IF p.sha256_original = p_sha256 AND p.referencia IS NOT DISTINCT FROM v_ref THEN
        RETURN jsonb_build_object('yaEnCurso', true, 'rutaAnterior', null);
      END IF;
      RAISE EXCEPTION 'Ya hay una conversion en curso para este intento';
    END IF;
    v_ruta_anterior := p.ruta_temporal;
  END IF;

  IF v.id IS NOT NULL AND v.salida > now() THEN
    v_nuevo_expires := least(v.salida, greatest(r.expires_at, now() + interval '15 minutes'));
    IF v_nuevo_expires > r.expires_at THEN
      UPDATE transporte.reservas SET expires_at = v_nuevo_expires WHERE id = r.id;
      UPDATE transporte.reserva_asientos SET expires_at = v_nuevo_expires WHERE reserva_id = r.id AND estado = 'RETENIDO';
    END IF;
  END IF;

  INSERT INTO transporte.comprobante_procesamientos(
    intento_id, reserva_id, cooperativa_id, actor_id, estado,
    nombre_original, mime_original, sha256_original, referencia, ruta_temporal, error_mensaje, intentos
  )
  VALUES (
    p_intento, r.id, r.cooperativa_id, transporte.actor(), 'PROCESANDO',
    p_nombre, p_mime, p_sha256, v_ref, p_ruta_temporal, NULL, 1
  )
  ON CONFLICT (intento_id) DO UPDATE SET
    actor_id = EXCLUDED.actor_id,
    estado = 'PROCESANDO',
    nombre_original = EXCLUDED.nombre_original,
    mime_original = EXCLUDED.mime_original,
    sha256_original = EXCLUDED.sha256_original,
    referencia = EXCLUDED.referencia,
    ruta_temporal = EXCLUDED.ruta_temporal,
    error_mensaje = NULL,
    comprobante_id = NULL,
    intentos = CASE
      WHEN comprobante_procesamientos.estado = 'ERROR' AND comprobante_procesamientos.sha256_original = EXCLUDED.sha256_original
      THEN comprobante_procesamientos.intentos + 1
      ELSE 1
    END,
    updated_at = now();

  RETURN jsonb_build_object('yaEnCurso', false, 'rutaAnterior', v_ruta_anterior);
END $function$;

CREATE OR REPLACE FUNCTION transporte.reintentar_procesamiento_comprobante(p_reserva uuid, p_intento uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE
  r transporte.reservas;
  i transporte.intentos_pago;
  v transporte.viajes;
  c transporte.comprobantes;
  p transporte.comprobante_procesamientos;
  v_nuevo_expires timestamptz;
BEGIN
  r := transporte.reserva_autorizada(p_reserva);
  PERFORM pg_advisory_xact_lock(hashtextextended(r.id::text, 0));
  SELECT * INTO r FROM transporte.reservas WHERE id = r.id FOR UPDATE;
  SELECT * INTO i FROM transporte.intentos_pago WHERE id = p_intento AND reserva_id = r.id FOR UPDATE;
  IF i.id IS NULL THEN
    RAISE EXCEPTION 'Intento no disponible' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO c FROM transporte.comprobantes WHERE intento_id = i.id;
  IF c.id IS NOT NULL THEN
    UPDATE transporte.comprobante_procesamientos
    SET estado = 'LISTO', comprobante_id = c.id, ruta_temporal = NULL, error_mensaje = NULL, updated_at = now()
    WHERE intento_id = i.id;
    RETURN jsonb_build_object('yaListo', true, 'comprobanteId', c.id);
  END IF;

  SELECT * INTO p FROM transporte.comprobante_procesamientos WHERE intento_id = i.id AND reserva_id = r.id FOR UPDATE;
  IF p.intento_id IS NULL THEN
    RAISE EXCEPTION 'No hay un procesamiento pendiente para reintentar' USING ERRCODE = 'P0002';
  END IF;
  IF p.estado = 'PROCESANDO' THEN
    RETURN jsonb_build_object('yaEnCurso', true);
  END IF;
  IF p.estado <> 'ERROR' OR p.ruta_temporal IS NULL THEN
    RAISE EXCEPTION 'El archivo temporal ya no está disponible para reintentar' USING ERRCODE = 'P0001';
  END IF;
  IF r.estado <> 'PENDIENTE' OR i.estado <> 'PENDIENTE' THEN
    RAISE EXCEPTION 'La reserva ya no admite reintentar el comprobante' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v FROM transporte.viajes WHERE id = r.viaje_id;
  IF v.id IS NOT NULL AND v.salida <= now() THEN
    RAISE EXCEPTION 'El viaje ya inició o venció' USING ERRCODE = 'P0001';
  END IF;
  IF r.expires_at <= now() THEN
    RAISE EXCEPTION 'El plazo de la reserva terminó' USING ERRCODE = 'P0001';
  END IF;

  IF v.id IS NOT NULL AND v.salida > now() THEN
    v_nuevo_expires := least(v.salida, greatest(r.expires_at, now() + interval '15 minutes'));
    IF v_nuevo_expires > r.expires_at THEN
      UPDATE transporte.reservas SET expires_at = v_nuevo_expires WHERE id = r.id;
      UPDATE transporte.reserva_asientos SET expires_at = v_nuevo_expires WHERE reserva_id = r.id AND estado = 'RETENIDO';
    END IF;
  END IF;

  UPDATE transporte.comprobante_procesamientos
  SET estado = 'PROCESANDO',
      error_mensaje = NULL,
      intentos = intentos + 1,
      updated_at = now()
  WHERE intento_id = i.id;

  RETURN jsonb_build_object('yaListo', false, 'yaEnCurso', false, 'rutaTemporal', p.ruta_temporal);
END $function$;

REVOKE ALL ON FUNCTION transporte.leer_procesamiento_comprobante(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION transporte.listar_procesamientos_pendientes() FROM PUBLIC;
REVOKE ALL ON FUNCTION transporte.completar_comprobante_webp(uuid, uuid, text, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION transporte.registrar_error_comprobante_webp(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION transporte.preparar_procesamiento_comprobante(uuid, text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION transporte.reintentar_procesamiento_comprobante(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION transporte.leer_procesamiento_comprobante(uuid) TO transporte_runtime;
GRANT EXECUTE ON FUNCTION transporte.listar_procesamientos_pendientes() TO transporte_runtime;
GRANT EXECUTE ON FUNCTION transporte.completar_comprobante_webp(uuid, uuid, text, integer, text) TO transporte_runtime;
GRANT EXECUTE ON FUNCTION transporte.registrar_error_comprobante_webp(uuid, text) TO transporte_runtime;
GRANT EXECUTE ON FUNCTION transporte.preparar_procesamiento_comprobante(uuid, text, text, text, text, text) TO transporte_runtime;
GRANT EXECUTE ON FUNCTION transporte.reintentar_procesamiento_comprobante(uuid, uuid) TO transporte_runtime;

CREATE OR REPLACE FUNCTION transporte.consultar_pago_cliente(p_reserva uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'transporte', 'pg_catalog'
AS $function$
DECLARE r transporte.reservas; resultado jsonb;
BEGIN
  r := transporte.reserva_autorizada(p_reserva);
  SELECT jsonb_build_object(
    'reserva', jsonb_build_object(
      'id', r.id, 'estado', r.estado, 'expires_at', r.expires_at, 'cantidad', r.cantidad,
      'total_centavos', r.total_centavos, 'cotizacion_version', r.cotizacion_version, 'aceptada_version', r.aceptada_version
    ),
    'viaje', (
      SELECT jsonb_build_object(
        'salida', v.salida + (po.minutos_desde_origen * interval '1 minute'),
        'llegada', v.salida + (pd.minutos_desde_origen * interval '1 minute'),
        'origen', co.nombre, 'destino', cd.nombre,
        'terminalOrigen', tor.nombre, 'terminalDestino', tde.nombre,
        'cooperativaId', c.id, 'cooperativa', c.nombre,
        'unidad', b.unidad, 'placa', b.placa, 'chasis', b.chasis, 'carroceria', b.carroceria,
        'servicio', g.nombre, 'pisos', pl.pisos
      )
      FROM transporte.viajes v
      JOIN transporte.frecuencias f ON f.id = v.frecuencia_id
      JOIN transporte.ruta_paradas po ON po.ruta_id = f.ruta_id AND po.orden = r.origen_orden
      JOIN transporte.ruta_paradas pd ON pd.ruta_id = f.ruta_id AND pd.orden = r.destino_orden
      JOIN transporte.terminales tor ON tor.id = po.terminal_id JOIN transporte.ciudades co ON co.id = tor.ciudad_id
      JOIN transporte.terminales tde ON tde.id = pd.terminal_id JOIN transporte.ciudades cd ON cd.id = tde.ciudad_id
      JOIN transporte.cooperativas c ON c.id = v.cooperativa_id JOIN transporte.buses b ON b.id = v.bus_id
      JOIN transporte.grupos_bus g ON g.id = b.grupo_id JOIN transporte.planos pl ON pl.id = v.plano_id
      WHERE v.id = r.viaje_id
    ),
    'cotizacion', (
      SELECT to_jsonb(q) - 'cooperativa_id'
      FROM transporte.cotizaciones q
      WHERE q.reserva_id = r.id AND q.version = coalesce(r.aceptada_version, r.cotizacion_version)
    ),
    'pasajeros', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'reservaAsientoId', a.id,
        'nombre', p.nombres || ' ' || p.apellidos,
        'documento', p.documento,
        'categoria', CASE p.tipo_pasajero WHEN 'NINO' THEN 'Niño' WHEN 'TERCERA_EDAD' THEN 'Tercera edad' WHEN 'DISCAPACIDAD' THEN 'Persona con discapacidad' ELSE 'Adulto' END,
        'asiento', pc.codigo, 'piso', pc.piso,
        'tarifaCentavos', cl.base_centavos, 'descuentoCentavos', cl.descuento_centavos,
        'servicioCentavos', cl.servicio_centavos, 'ivaCentavos', cl.iva_centavos, 'impuestoBp', cl.impuesto_bp
      ) ORDER BY pc.piso, pc.fila, pc.columna)
      FROM transporte.reserva_asientos a
      JOIN transporte.plano_celdas pc ON pc.id = a.asiento_id
      JOIN transporte.pasajeros p ON p.reserva_asiento_id = a.id
      LEFT JOIN transporte.cotizaciones q ON q.reserva_id = r.id AND q.version = coalesce(r.aceptada_version, r.cotizacion_version)
      LEFT JOIN transporte.cotizacion_lineas cl ON cl.cotizacion_id = q.id AND cl.reserva_asiento_id = a.id
      LEFT JOIN transporte.beneficios be ON be.id = cl.beneficio_id
      WHERE a.reserva_id = r.id
    ), '[]'::jsonb),
    'cuentas', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', a.id, 'banco', b.nombre, 'tipo', a.tipo, 'numero', a.numero,
        'titular', a.titular, 'ruc', a.documento_titular, 'qrArchivoId', a.qr_archivo_id
      ) ORDER BY b.nombre, a.id)
      FROM transporte.cuentas_bancarias a JOIN transporte.bancos b ON b.id = a.banco_id
      WHERE a.cooperativa_id = r.cooperativa_id AND a.activa AND b.activo
    ), '[]'::jsonb),
    'metodos', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', m.codigo, 'nombre', m.nombre, 'tipo', m.tipo,
        'habilitado', cfg.habilitado AND m.adaptador_disponible AND m.codigo IN ('BANCO', 'PAYPHONE'),
        'instrucciones', cfg.instrucciones
      ) ORDER BY m.nombre)
      FROM transporte.cooperativa_metodos_pago cfg JOIN transporte.metodos_pago m ON m.id = cfg.metodo_id
      WHERE cfg.cooperativa_id = r.cooperativa_id
    ), '[]'::jsonb),
    'politica', (
      SELECT jsonb_build_object('maxBytes', p.max_bytes, 'mimes', p.mimes, 'referenciaObligatoria', p.referencia_obligatoria)
      FROM transporte.politica_comprobantes p WHERE p.cooperativa_id = r.cooperativa_id
    ),
    'intento', (
      SELECT jsonb_build_object(
        'id', i.id, 'estado', i.estado, 'cuentaId', i.cuenta_id, 'cuentaSnapshot', i.cuenta_snapshot,
        'metodo', m.nombre, 'metodoCodigo', m.codigo, 'proveedorOrden', i.proveedor_orden, 'totalCentavos', i.total_centavos
      )
      FROM transporte.intentos_pago i JOIN transporte.metodos_pago m ON m.id = i.metodo_id
      WHERE i.reserva_id = r.id
      ORDER BY (i.estado IN ('PENDIENTE', 'EN_REVISION', 'APROBADO')) DESC, i.created_at DESC, i.id DESC
      LIMIT 1
    ),
    'comprobante', (
      SELECT jsonb_build_object(
        'id', c.id, 'estado', c.estado, 'motivo', c.motivo, 'referencia', c.referencia,
        'archivoId', a.id, 'bytes', a.bytes, 'mime', a.mime,
        'nombre', regexp_replace(a.ruta_privada, '^.*/', ''), 'version', c.version
      )
      FROM transporte.comprobantes c
      JOIN transporte.intentos_pago i ON i.id = c.intento_id
      JOIN transporte.archivos a ON a.id = c.archivo_id
      WHERE i.reserva_id = r.id
      ORDER BY (i.estado IN ('PENDIENTE', 'EN_REVISION', 'APROBADO')) DESC, i.created_at DESC, i.id DESC
      LIMIT 1
    ),
    'procesamientoComprobante', (
      SELECT jsonb_build_object(
        'intentoId', cp.intento_id,
        'estado', cp.estado,
        'nombreOriginal', cp.nombre_original,
        'mimeOriginal', cp.mime_original,
        'referencia', cp.referencia,
        'error', cp.error_mensaje,
        'comprobanteId', cp.comprobante_id,
        'intentos', cp.intentos,
        'puedeReintentar', cp.estado = 'ERROR' AND cp.ruta_temporal IS NOT NULL,
        'updatedAt', cp.updated_at
      )
      FROM transporte.comprobante_procesamientos cp
      JOIN transporte.intentos_pago i ON i.id = cp.intento_id
      WHERE cp.reserva_id = r.id
      ORDER BY (i.estado IN ('PENDIENTE', 'EN_REVISION', 'APROBADO')) DESC, cp.updated_at DESC
      LIMIT 1
    ),
    'compra', (
      SELECT jsonb_build_object(
        'id', c.id, 'codigo', c.codigo, 'estado', c.estado,
        'totalPagadoCentavos', c.total_pagado_centavos, 'viajeSnapshot', c.viaje_snapshot
      )
      FROM transporte.compras c WHERE c.reserva_id = r.id
    ),
    'documento', (
      SELECT jsonb_build_object('id', b.id, 'qrId', b.qr_id, 'estado', b.estado, 'archivoId', b.archivo_id)
      FROM transporte.boletos b JOIN transporte.compras c ON c.id = b.compra_id
      WHERE c.reserva_id = r.id
    )
  ) INTO resultado;
  RETURN resultado;
END $function$;

COMMIT;
