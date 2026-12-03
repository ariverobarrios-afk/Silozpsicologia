# Leads del formulario y reserva de la primera sesión

Quien rellena el formulario de la web ya no se queda en «te llamaremos»: al pulsar
**Solicitar sesión de valoración** pasa a `/reservar/<token>`, ve los huecos libres de
Silvia y reserva su primera sesión (25 €). Todo lead queda guardado y apuntado en la
hoja, reserve o no, y el aviso a la consulta dice si ha reservado.

## Flujo

| Paso | Qué pasa |
|---|---|
| 1. Envía el formulario | `api/contact.ts` guarda el lead en `leads`, añade una fila a la hoja «Leads Siloz» con **Reservó sesión = No** y devuelve el token. |
| 2. Elige hueco | `/reservar/<token>` pide los huecos a `api/lead-slots.ts` (`lead_free_slots()`). |
| 3. Reserva | `api/lead-book.ts` llama a `book_lead()`: en una transacción crea la **ficha del paciente** (sin cuenta, como un alta sin invitación) y la **cita de primera sesión** (25 €, online, en la agenda como cualquier otra, con los datos del formulario en las notas). |
| 4. Emails | Al lead: día y hora, precio, **número de cuenta** (el IBAN de `consent_settings`), titular, concepto y **WhatsApp +34 620 450 696**. A la consulta: aviso «✅ CON reserva». La hoja pasa a **Reservó sesión = Sí** con la fecha. |
| Si no reserva | A los 15 min (la revisión de `api/reminders.ts`, que corre cada 15 min) llega el aviso «⚠️ SIN reserva — llamar». Si reserva más tarde, llega otro aviso «✅ ya ha reservado» y la hoja se actualiza. |

El aviso a la consulta va a `CONTACT_TO_EMAIL` (el mismo buzón que antes).
Si el lead no se pudiera guardar en Supabase, se avisa al momento por email como antes y
se le manda a `/gracias`.

El día antes, el lead recibe el recordatorio normal de cita, que ya avisa si la sesión
está pendiente de pago.

## Qué huecos se ofrecen

Se calculan solos, sin tener que abrir agenda:

- Días y horas de `lead_booking_settings` (por defecto **lunes a sábado, sesiones que empiezan
  de 11:00 a 20:00 —la última, de 20:00 a 21:00—, cada hora, de 50 min**). Dentro de ese marco
  se ofrece todo lo que esté libre en la agenda de Silvia.
- **Nunca en días de Psicolink**: los marcados en la agenda y, si no hay nada marcado,
  miércoles y viernes (igual que la agenda del panel).
- Sin chocar con **citas ni eventos** de la agenda.
- Con al menos **24 h** de antelación y hasta **14 días** vista.

Cambiar el horario (Supabase → SQL Editor, sin desplegar):

```sql
-- Solo martes y jueves de 16:00 a 20:00
update public.lead_booking_settings
   set weekdays = '{2,4}', day_start = '16:00', day_end = '20:00', updated_at = now()
 where id = 1;
-- Pausar la reserva online (el formulario sigue funcionando y se avisa para llamar)
update public.lead_booking_settings set enabled = false where id = 1;
```

| Ajuste | Por defecto | Significado |
|---|---|---|
| `weekdays` | `{1,2,3,4,5,6}` | Días ISO (1 = lunes … 7 = domingo). |
| `day_start` / `day_end` | 11:00 / 21:00 | La sesión tiene que empezar y acabar dentro. |
| `slot_minutes` / `step_minutes` | 50 / 60 | Duración y cada cuánto empieza un hueco. |
| `min_advance_hours` | 24 | Antelación mínima. |
| `window_days` | 14 | Hasta cuándo se ofrece. |
| `price_cents` | 2500 | Precio de la primera sesión. |

## Casos especiales

- **Ya es paciente** (su email está en una ficha): no se crea otra; se le pide que escriba por WhatsApp.
- **Ya reservó** con ese enlace: la página muestra su cita.
- **Dos personas a la vez en la misma hora**: solo una la consigue (bloqueo en `book_lead()`); la otra ve «Esa hora ya no está libre».
- **No hay huecos**: la página le dice que le contactaremos y le da el WhatsApp.

## Hoja de Google: script nuevo (hay que pegarlo una vez)

La hoja necesita un Apps Script que sepa **añadir** el lead y **actualizarlo** al reservar.
Añade tres columnas al final si no existen: «Reservó sesión», «Cita reservada» e «ID lead».
Las columnas de siempre (A–I) se rellenan igual que hasta ahora y las que se apuntan a mano
(«Tipo», «Empezó terapia», «Detalle») no se tocan.

1. Abre la hoja «Leads Siloz» → **Extensiones → Apps Script**.
2. Copia tu línea `const SECRET = "…";` (es la contraseña que ya está en Vercel), sustituye
   todo el código por el de abajo y vuelve a poner tu línea `SECRET` arriba.
3. **Implementar → Gestionar implementaciones → ✏️ (editar) → Versión: Nueva versión → Implementar**.
   Así la URL `/exec` no cambia y no hay que tocar Vercel.

```javascript
const SECRET = "TU_SECRETO"; // ← deja la tuya

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    if (SECRET && data.secret !== SECRET) return out("forbidden");
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName("Contactos") || ss.getSheets()[0];
    const col = ensureColumns(sheet, ["Reservó sesión", "Cita reservada", "ID lead"]);

    if (data.action === "update") {
      if (!data.leadId) return out("missing leadId");
      const last = sheet.getLastRow();
      if (last < 2) return out("not found");
      const ids = sheet.getRange(2, col["ID lead"], last - 1, 1).getValues();
      for (let i = ids.length - 1; i >= 0; i--) {
        if (String(ids[i][0]) === String(data.leadId)) {
          sheet.getRange(i + 2, col["Reservó sesión"]).setValue(data.booked || "Sí");
          sheet.getRange(i + 2, col["Cita reservada"]).setValue(data.appointment || "");
          return out("ok");
        }
      }
      return out("not found");
    }

    // Lead nuevo: mismas columnas A–I que siempre.
    sheet.appendRow([
      data.timestamp || new Date().toISOString(),
      data.name || "",
      data.phone || "",
      data.email || "",
      data.sessionType || "",
      data.whatToWork || "",
      data.previousTherapy || "",
      data.wantsProcess || "",
      data.message || "",
    ]);
    const row = sheet.getLastRow();
    sheet.getRange(row, col["Reservó sesión"]).setValue(data.booked || "No");
    sheet.getRange(row, col["Cita reservada"]).setValue(data.appointment || "");
    sheet.getRange(row, col["ID lead"]).setValue(data.leadId || "");
    return out("ok");
  } catch (err) {
    return out("error: " + err);
  }
}

// Devuelve {cabecera: nº de columna} y crea al final las que falten.
function ensureColumns(sheet, names) {
  const width = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, width).getValues()[0].map(String);
  const col = {};
  let next = width + 1;
  names.forEach((n) => {
    const i = headers.indexOf(n);
    if (i >= 0) col[n] = i + 1;
    else {
      sheet.getRange(1, next).setValue(n);
      col[n] = next++;
    }
  });
  return col;
}

function out(text) {
  return ContentService.createTextOutput(text);
}
```

Hasta que se pegue el script nuevo, el script viejo añadiría una fila casi vacía cada vez
que alguien reserve (no entiende «actualizar»). Por eso hay que pegarlo **antes** de publicar.

## Base de datos

`supabase/migrations/20261203_leads_reserva.sql` (también al final de `supabase/schema.sql`):
tablas `leads` y `lead_booking_settings`, funciones `is_psicolink_day()`, `lead_free_slots()`
y `book_lead()`. Solo `service_role` reserva y lee huecos; la psicóloga puede leer `leads`.

Ver los leads y si reservaron:

```sql
select created_at, name, phone, email, booked_at is not null as reservo, notified_status
  from public.leads order by created_at desc;
```

## Pruebas

- `npm test` → `tests/leads.test.ts` (emails y token).
- `npm run test:db` → `supabase/tests/leads.test.sql`: horario, días de Psicolink, horas
  ocupadas, reserva, ficha y cita creadas, lead ya reservado, ya paciente y permisos.
