import test from "node:test";
import assert from "node:assert/strict";
import {
  detenerStream,
  solicitarStreamCamaraTrasera,
  traducirErrorCamara,
  verificarSoporteCamara,
} from "../src/features/abordaje/escanerQr.ts";

test("verificarSoporteCamara exige contexto seguro HTTPS y MediaDevices", () => {
  const sinHttps = verificarSoporteCamara({
    isSecureContext: false,
    mediaDevices: {
      getUserMedia: async () => ({}) as MediaStream,
    },
  });
  assert.equal(sinHttps.ok, false);
  if (!sinHttps.ok) {
    assert.match(sinHttps.motivo, /HTTPS/i);
    assert.ok(sinHttps.pasos.length >= 2);
  }

  const sinMedia = verificarSoporteCamara({
    isSecureContext: true,
    mediaDevices: undefined,
  });
  assert.equal(sinMedia.ok, false);
  if (!sinMedia.ok) {
    assert.match(sinMedia.motivo, /cámara/i);
    assert.ok(sinMedia.pasos.some((p) => /Safari|Chrome/i.test(p)));
  }

  const soportado = verificarSoporteCamara({
    isSecureContext: true,
    mediaDevices: {
      getUserMedia: async () => ({}) as MediaStream,
    },
  });
  assert.deepEqual(soportado, { ok: true });
});

test("solicitarStreamCamaraTrasera prioriza facingMode environment y hace fallback tras OverconstrainedError", async () => {
  const llamadas: MediaStreamConstraints[] = [];
  const fakeStream = { getTracks: () => [] } as unknown as MediaStream;

  const streamDirecto = await solicitarStreamCamaraTrasera({
    getUserMedia: async (constraints) => {
      llamadas.push(constraints!);
      return fakeStream;
    },
  });
  assert.equal(streamDirecto, fakeStream);
  assert.equal(llamadas.length, 1);
  assert.deepEqual((llamadas[0].video as MediaTrackConstraints).facingMode, {
    ideal: "environment",
  });

  const llamadasFallback: MediaStreamConstraints[] = [];
  let intento = 0;
  const streamFallback = await solicitarStreamCamaraTrasera({
    getUserMedia: async (constraints) => {
      llamadasFallback.push(constraints!);
      intento += 1;
      if (intento === 1) {
        const err = new Error("Constraints rejected");
        err.name = "OverconstrainedError";
        throw err;
      }
      return fakeStream;
    },
  });
  assert.equal(streamFallback, fakeStream);
  assert.equal(llamadasFallback.length, 2);
  assert.equal(llamadasFallback[1].video, true);
  assert.equal(llamadasFallback[1].audio, false);
});

test("solicitarStreamCamaraTrasera propaga NotAllowedError y traducirErrorCamara da pasos Android e iOS", async () => {
  await assert.rejects(
    () =>
      solicitarStreamCamaraTrasera({
        getUserMedia: async () => {
          const err = new Error("Denied");
          err.name = "NotAllowedError";
          throw err;
        },
      }),
    (err: unknown) => (err as { name?: string })?.name === "NotAllowedError",
  );

  const detalle = traducirErrorCamara({ name: "NotAllowedError" });
  assert.match(detalle.motivo, /permiso/i);
  assert.ok(detalle.pasos.some((p) => /Safari/i.test(p)));
  assert.ok(detalle.pasos.some((p) => /Chrome/i.test(p)));
});

test("detenerStream detiene todos los tracks y limpia srcObject del video", () => {
  let detenidos = 0;
  const fakeStream = {
    getTracks: () => [
      { stop: () => { detenidos += 1; } },
      { stop: () => { detenidos += 1; } },
    ],
  } as unknown as MediaStream;
  const fakeVideo = { srcObject: fakeStream as MediaProvider };

  detenerStream(fakeStream, fakeVideo);
  assert.equal(detenidos, 2);
  assert.equal(fakeVideo.srcObject, null);
});
