'use strict';

async function lockBorradorPeriodo(client, { anio, mes, arsUnidadId }) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1::text))', [
    ['asig:borrador-periodo', String(arsUnidadId || ''), String(anio || ''), String(mes || '')].join('|'),
  ]);
}

module.exports = { lockBorradorPeriodo };
