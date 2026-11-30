import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canalVideollamada,
  citaAunAbierta,
  dentroDeVentana,
  filtrarIceServers,
  llamadaEnCurso,
} from "../shared/videollamada";
import { TURN_TTL_SECONDS, generarIceServers } from "../server/videollamada";
import iceServers from "../api/videollamada/ice-servers";
import finalizar from "../api/videollamada/finalizar";

const CLOUDFLARE_RESPONSE = {
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:53?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turn:turn.cloudflare.com:80?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "usuario-temporal",
      credential: "clave-temporal",
    },
  ],
};

test("filtrarIceServers quita el puerto 53 y lo que no es válido", () => {
  const out = filtrarIceServers(CLOUDFLARE_RESPONSE.iceServers);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { urls: ["stun:stun.cloudflare.com:3478"] });
  assert.ok(!/:53[?"]/.test(JSON.stringify(out)));
  assert.equal(out[1].username, "usuario-temporal");
  assert.equal((out[1].urls as string[]).length, 5);
  // Puertos que empiezan por 53 (5349) se mantienen.
  assert.ok((out[1].urls as string[]).includes("turns:turn.cloudflare.com:5349?transport=tcp"));
  assert.deepEqual(filtrarIceServers([{ urls: "turn:x:53" }, null, 3, { urls: "stun:y:3478" }]), [{ urls: ["stun:y:3478"] }]);
  assert.deepEqual(filtrarIceServers(undefined), []);
});

test("ventana del paciente: de 10 min antes a 30 min después del fin", () => {
  const a = { starts_at: "2026-11-30T09:00:00Z", duration_minutes: 50 };
  const at = (iso: string) => new Date(iso).getTime();
  assert.equal(dentroDeVentana(a, at("2026-11-30T08:49:59Z")), false);
  assert.equal(dentroDeVentana(a, at("2026-11-30T08:50:00Z")), true);
  assert.equal(dentroDeVentana(a, at("2026-11-30T10:20:00Z")), true);
  assert.equal(dentroDeVentana(a, at("2026-11-30T10:20:01Z")), false);
  assert.equal(citaAunAbierta(a, at("2026-11-30T10:10:00Z")), true);
  assert.equal(citaAunAbierta(a, at("2026-11-30T10:21:00Z")), false);
  assert.equal(canalVideollamada("abc"), "videollamada:abc");
});

test("llamada en curso: sin colgar y de menos de 4 horas", () => {
  const now = new Date("2026-11-30T12:00:00Z").getTime();
  assert.equal(llamadaEnCurso({ started_at: "2026-11-30T11:00:00Z", ended_at: null }, now), true);
  assert.equal(llamadaEnCurso({ started_at: "2026-11-30T11:00:00Z", ended_at: "2026-11-30T11:30:00Z" }, now), false);
  assert.equal(llamadaEnCurso({ started_at: "2026-11-30T07:00:00Z", ended_at: null }, now), false);
  assert.equal(llamadaEnCurso(null, now), false);
});

test("generarIceServers llama a Cloudflare con el TTL y no expone las claves", async () => {
  const realFetch = globalThis.fetch;
  const realError = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  try {
    delete process.env.CLOUDFLARE_TURN_KEY_ID;
    delete process.env.CLOUDFLARE_TURN_API_TOKEN;
    assert.deepEqual(await generarIceServers(), { ok: false, reason: "not_configured" });

    process.env.CLOUDFLARE_TURN_KEY_ID = "clave-id";
    process.env.CLOUDFLARE_TURN_API_TOKEN = "token-secreto";
    let seen: { url: string; init: RequestInit } | null = null;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify(CLOUDFLARE_RESPONSE), { status: 201 });
    }) as typeof fetch;
    const r = await generarIceServers();
    assert.ok(r.ok);
    assert.equal(seen!.url, "https://rtc.live.cloudflare.com/v1/turn/keys/clave-id/credentials/generate-ice-servers");
    assert.equal(seen!.init.method, "POST");
    assert.equal((seen!.init.headers as Record<string, string>).Authorization, "Bearer token-secreto");
    assert.deepEqual(JSON.parse(String(seen!.init.body)), { ttl: TURN_TTL_SECONDS });
    assert.equal(TURN_TTL_SECONDS, 14400);
    assert.ok(r.ok && !JSON.stringify(r.iceServers).includes("token-secreto"));
    assert.ok(r.ok && !/:53[?"]/.test(JSON.stringify(r.iceServers)));

    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "credencial-x" }), { status: 401 })) as typeof fetch;
    assert.deepEqual(await generarIceServers(), { ok: false, reason: "cloudflare_error" });
    globalThis.fetch = (async () => { throw new Error("sin red"); }) as typeof fetch;
    assert.deepEqual(await generarIceServers(), { ok: false, reason: "cloudflare_error" });
    globalThis.fetch = (async () => new Response(JSON.stringify({ iceServers: [] }), { status: 201 })) as typeof fetch;
    assert.deepEqual(await generarIceServers(), { ok: false, reason: "cloudflare_error" });

    const logs = logged.join("\n");
    for (const secret of ["token-secreto", "clave-temporal", "usuario-temporal", "credencial-x"]) {
      assert.ok(!logs.includes(secret), `no se registra ${secret}`);
    }
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    delete process.env.CLOUDFLARE_TURN_KEY_ID;
    delete process.env.CLOUDFLARE_TURN_API_TOKEN;
  }
});

test("los endpoints de videollamada exigen sesión", async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  try {
    for (const handler of [iceServers, finalizar]) {
      const get = await handler(new Request("https://x.test/api", { method: "GET" }));
      assert.equal(get.status, 405);
      const anon = await handler(new Request("https://x.test/api", { method: "POST", body: "{}" }));
      assert.equal(anon.status, 401);
    }
  } finally {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
});
