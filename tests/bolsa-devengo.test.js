const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bolsaDeRegla,
  normalizeBolsa,
  bolsaSql,
} = require('../src/utils/bolsaDevengo');

test('bolsaDeRegla: Regla_Especial va a la bolsa especial y el resto a normal', () => {
  assert.equal(bolsaDeRegla('Regla_Especial'), 'especial');
  assert.equal(bolsaDeRegla('Regla_Cuadrante'), 'especial');
  assert.equal(bolsaDeRegla('Regla_Normal'), 'normal');
  assert.equal(bolsaDeRegla(null), 'normal');
  assert.equal(bolsaDeRegla(''), 'normal');
});

test('normalizeBolsa: valores desconocidos caen en normal', () => {
  assert.equal(normalizeBolsa('Especial'), 'especial');
  assert.equal(normalizeBolsa('otra'), 'normal');
  assert.equal(normalizeBolsa(undefined), 'normal');
});

test('bolsaSql trata el histórico sin bolsa como normal', () => {
  assert.match(bolsaSql('m'), /COALESCE\(NULLIF\(m\.bolsa, ''\), 'normal'\)/);
});
