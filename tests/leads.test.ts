import { test } from "node:test";
import assert from "node:assert/strict";
import { emailAvisoLead, emailConfirmacionLead, formatIban, isLeadToken, type Lead } from "../server/leads";

const lead: Lead = {
  id: "00000000-0000-0000-0000-000000000001",
  created_at: "2026-12-03T10:00:00Z",
  name: "Ana López",
  email: "ana@example.com",
  phone: "600 000 000",
  session_type: null,
  what_to_work: "Ansiedad",
  previous_therapy: "No",
  wants_process: "Sí",
  message: "Hola, quiero empezar",
  form_location: "home",
  appointment_id: null,
  booked_at: null,
  notified_at: null,
  notified_status: null,
};
// Miércoles 9/12/2026 17:00 en Madrid (UTC+1).
const booking = {
  starts_at: "2026-12-09T16:00:00Z",
  ends_at: "2026-12-09T16:50:00Z",
  duration_minutes: 50,
  price_cents: 2500,
  iban: "ES0012345678901234567890",
  appointment_id: "a1",
};

test("token del lead", () => {
  assert.equal(isLeadToken("a".repeat(64)), true);
  assert.equal(isLeadToken("a".repeat(63)), false);
  assert.equal(isLeadToken("G".repeat(64)), false);
  assert.equal(isLeadToken(undefined), false);
});

test("IBAN en grupos de 4", () => {
  assert.equal(formatIban("es00 1234567890"), "ES00 1234 5678 90");
});

test("aviso a la consulta: sin reserva", () => {
  const e = emailAvisoLead(lead, "sin_reserva", "https://silozpsicologia.com");
  assert.match(e.asunto, /SIN reserva — llamar: Ana López — 600 000 000/);
  assert.match(e.texto, /¿Ha reservado sesión\?: No/);
  assert.match(e.texto, /llamarle/);
  assert.equal(e.responderA, "ana@example.com");
});

test("aviso a la consulta: con reserva y enlace a la cita", () => {
  const e = emailAvisoLead(lead, "reservada", "https://silozpsicologia.com", booking);
  assert.match(e.asunto, /CON reserva \(Miércoles, 9 de diciembre de 2026 a las 17:00\)/i);
  assert.match(e.texto, /¿Ha reservado sesión\?: Sí: /);
  assert.match(e.texto, /panel#cita\/a1/);
  const tarde = emailAvisoLead(lead, "reservada_tarde", "https://silozpsicologia.com", booking);
  assert.match(tarde.asunto, /ya ha reservado/);
});

test("confirmación al lead: fecha, precio, cuenta y WhatsApp", () => {
  const e = emailConfirmacionLead(lead, booking, "Silvia Titular");
  assert.equal(e.para, "ana@example.com");
  assert.match(e.asunto, /17:00/);
  assert.match(e.texto, /Ana, tu primera sesión está reservada/);
  assert.match(e.texto, /25 €/);
  assert.match(e.texto, /ES00 1234 5678 9012 3456 7890/);
  assert.match(e.texto, /Titular: Silvia Titular/);
  assert.match(e.texto, /\+34 620 450 696/);
  assert.match(e.html, /wa\.me\/34620450696/);
  const sinIban = emailConfirmacionLead(lead, { ...booking, iban: null });
  assert.doesNotMatch(sinIban.texto, /transferencia a la cuenta/);
});
