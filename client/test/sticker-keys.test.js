const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const keys = require('../renderer/sticker-keys');

test('Совон — 24 разных основных эмодзи и локальные WebP', () => {
  assert.equal(keys.primary.length,24);
  assert.equal(new Set(keys.primary.map(label => label.split(' ')[0])).size,24);
  for (const [i,label] of keys.primary.entries()) {
    assert.equal(keys.tags(label),label);
    const file = fs.readFileSync(path.join(__dirname,'../renderer/studio/sovon',i+1+'.webp'));
    assert.equal(file.subarray(8,12).toString(),'WEBP');
    assert(keys.match(keys.primary,keys.lookup(label.split(' ')[0]).keys,i));
  }
});

test('Оттенки кожи, составные эмодзи и варианты сердца', () => {
  for (const [one,two] of [['👍🏽','👍'],['❤','❤️'],['👩🏼‍💻','👩‍💻'],['🏳️‍🌈','🏳️‍🌈'],['🇷🇺','🇷🇺']]) {
    assert(keys.match([one],keys.lookup(two).keys,0));
  }
  assert.equal(keys.tags('👋👋❤️'), '👋 ❤️');
  for (const invalid of ['а','1','🏽','😄 😆 😘 😎','<img>']) assert.equal(keys.tags(invalid),null);
});

test('Подсказки работают только для отдельных фраз и одиночных эмодзи', () => {
  for (const [query,expected] of [[' ОК! ','👌'],['Okay','👌'],['спс','🙏'],['Спасибо большое!','🙏'],['привет','👋']]) {
    assert.equal(keys.lookup(query).choices[0],expected);
  }
  for (const text of ['окн','спс за кофе','при','хорошо 👌','👍👍','', '1','a'.repeat(10000)]) {
    assert.equal(keys.lookup(text),null);
  }
});

test('Словарь, разговорная речь и общие метки кастомных смайликов', () => {
  for (const [query,tag] of [['сова','🦉'],['окно','🪟'],['бабочка','🦋'],['butterfly','🦋'],['ПОН!','👌'],['СЯБ','🙏'],['УЛЫБКА','😁']]) {
    assert(keys.match([tag],keys.lookup(query).keys,0),query);
  }
  for (const query of [keys.lookup('😁'),keys.byEmoji('😁 😊')]) {
    assert.deepEqual(query.choices,[]);
    assert(keys.match(['😁 😄'],query.keys,0));
    assert(!keys.match(['😄'],query.keys,0));
  }
  for (const word of ['__proto__','constructor','👍👍','просто пишу','я','для']) assert.equal(keys.lookup(word),null);
});
