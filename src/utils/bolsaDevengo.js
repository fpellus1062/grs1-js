const BOLSAS = ['normal', 'especial'];

function bolsaDeRegla(categoriaRegla) {
  return ['Regla_Especial', 'Regla_Cuadrante'].includes(String(categoriaRegla || '').trim())
    ? 'especial'
    : 'normal';
}

function normalizeBolsa(value, fallback = 'normal') {
  const bolsa = String(value || '').trim().toLowerCase();
  return BOLSAS.includes(bolsa) ? bolsa : fallback;
}

// Fragmento SQL: histórico sin bolsa cuenta como 'normal'.
const BOLSA_SQL = bolsaSql();

function bolsaSql(alias = '') {
  const col = alias ? `${alias}.bolsa` : 'bolsa';
  return `COALESCE(NULLIF(${col}, ''), 'normal')`;
}

module.exports = { BOLSAS, BOLSA_SQL, bolsaSql, bolsaDeRegla, normalizeBolsa };
