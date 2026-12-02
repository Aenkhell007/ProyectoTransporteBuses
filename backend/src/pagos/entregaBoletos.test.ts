import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canalesEntrega,
  dispararEntregas,
  entregar,
  errorEntrega,
  procesarEntregas,
} from './entregaBoletos';
import { ErrorCorreo } from '../auth/brevo';
import { pool } from '../database';

const claves = [
  'BOLETOS_DESDE',
  'BOLETOS_EMAIL_ACTIVO',
  'BREVO_API_KEY',
  'BREVO_SENDER_EMAIL',
];

async function entorno(fn: () => Promise<void>) {
  const antes = Object.fromEntries(claves.map((k) => [k, process.env[k]]));
  try {
    for (const k of claves) delete process.env[k];
    await fn();
  } finally {
    for (const k of claves) {
      if (antes[k] === undefined) delete process.env[k];
      else process.env[k] = antes[k];
    }
  }
}

function preparar() {
  Object.assign(process.env, {
    BOLETOS_DESDE: '2026-11-16T00:00:00Z',
    BOLETOS_EMAIL_ACTIVO: 'true',
    BREVO_API_KEY: 'solo-prueba',
    BREVO_SENDER_EMAIL: 'qa@example.invalid',
  });
}

test('entrega: exige activación explícita, fecha de corte y credenciales de correo', () =>
  entorno(async () => {
    assert.deepEqual(canalesEntrega(), { EMAIL: false });
    preparar();
    assert.deepEqual(canalesEntrega(), { EMAIL: true });
    process.env.BOLETOS_EMAIL_ACTIVO = 'false';
    assert.deepEqual(canalesEntrega(), { EMAIL: false });
    preparar();
    delete process.env.BOLETOS_DESDE;
    assert.deepEqual(canalesEntrega(), { EMAIL: false });
  }));

test('correo de boleto adjunta PDF privado e idempotencia sin enviar mensajes reales', () =>
  entorno(async () => {
    preparar();
    const anterior = globalThis.fetch;
    globalThis.fetch = (async (url, init) => {
      assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
      const b = JSON.parse(String(init?.body));
      assert.equal(b.to[0].email, 'cliente@example.invalid');
      assert.equal(b.headers.IdempotencyKey, 'evento-unico');
      assert.equal(Buffer.from(b.attachment[0].content, 'base64').toString(), '%PDF-prueba');
      return new Response('{"messageId":"proveedor-1"}', { status: 201 });
    }) as typeof fetch;
    try {
      assert.equal(
        await entregar(
          {
            notificacion_id: 'evento-unico',
            canal: 'EMAIL',
            compra_id: 'compra',
            codigo: 'GC-TEST',
            email: 'cliente@example.invalid',
            archivo_clave: 'prueba',
          },
          Buffer.from('%PDF-prueba'),
        ),
        'proveedor-1',
      );
    } finally {
      globalThis.fetch = anterior;
    }
  }));

test('correo rechaza destinatarios inválidos y clasifica errores de Brevo correctamente', async () => {
  await assert.rejects(
    () =>
      entregar(
        {
          notificacion_id: 'id',
          canal: 'EMAIL',
          compra_id: 'compra',
          codigo: 'GC-TEST',
          email: 'correo-invalido',
          archivo_clave: 'prueba',
        },
        Buffer.from('%PDF-prueba'),
      ),
    /CORREO_NO_VALIDO/,
  );
  assert.equal(errorEntrega(new Error('timeout')), 'RESULTADO_DESCONOCIDO');
  assert.equal(errorEntrega(new Error('CORREO_NO_VALIDO')), 'CORREO_NO_VALIDO');
  assert.equal(errorEntrega(new ErrorCorreo(503, 'unavailable')), 'REINTENTABLE');
  assert.equal(errorEntrega(new ErrorCorreo(400, 'duplicate_parameter')), 'ACEPTADO_DUPLICADO');
  assert.equal(errorEntrega(new ErrorCorreo(400, 'invalid_parameter')), 'PROVEEDOR_RECHAZO');
});

test('cola desactivada no consulta ni envía; un fallo incierto se registra sin exponer datos', () =>
  entorno(async () => {
    let consultas = 0;
    let envios = 0;
    await procesarEntregas({
      db: {
        query: async () => {
          consultas++;
          return { rows: [] };
        },
      } as any,
      leer: async () => Buffer.from('PDF'),
      enviar: async () => {
        envios++;
        return 'x';
      },
    });
    assert.equal(consultas, 0);
    assert.equal(envios, 0);
    preparar();
    let tomada = false;
    await procesarEntregas({
      db: {
        query: async (sql: string, valores: any[]) => {
          if (sql.includes('reclamar')) {
            if (tomada) return { rows: [] };
            tomada = true;
            return { rows: [{ notificacion_id: 'id', canal: 'EMAIL', archivo_clave: 'privado' }] };
          }
          assert.deepEqual(valores, ['id', false, null, 'RESULTADO_DESCONOCIDO']);
          return { rows: [] };
        },
      } as any,
      leer: async () => Buffer.from('PDF'),
      enviar: async () => {
        throw new Error('destinatario secreto');
      },
    });
  }));

test('una entrega nueva durante un envío programa otro turno sin solapar consultas', (context) =>
  entorno(async () => {
    preparar();
    let liberarPrimera!: () => void;
    const primeraConsulta = new Promise<void>((resolve) => {
      liberarPrimera = resolve;
    });
    const consulta = context.mock.method(pool, 'query', async () => {
      await primeraConsulta;
      return { rows: [] };
    });

    try {
      dispararEntregas();
      dispararEntregas();
      dispararEntregas();
      assert.equal(consulta.mock.callCount(), 1);
    } finally {
      liberarPrimera();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(consulta.mock.callCount(), 2);
  }));
