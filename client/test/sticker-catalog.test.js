'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { packName } = require('../renderer/pack-link');
const { describe, loadPack, registerPacks } = require('../sticker-catalog');

const id = '12345678-9abc-4def-8012-3456789abcde';
const html = '<div id="vue-sticker-pack" data-object-id="' + id + '" data-total="40" data-link="shlya_2" data-is-animated="false"><a href="/_/stickers/123/456/' + id + '/1.webp"></a>';

test('ссылки на наборы, без обработки других команд Telegram', () => {
  for (const prefix of ['https://tlgrm.ru/stickers/','https://t.me/addstickers/','tg://addstickers?set=','']) {
    assert.equal(packName(prefix + 'shlya_2'),'shlya_2');
    assert.equal(packName(prefix + 'shlya_2',true),null);
  }
  for (const url of ['tg://resolve?domain=a','https://tlgrm.ru@localhost/stickers/x','https://t.me/addstickers/%2e%2e','sozvon-stickers://addstickers?set=a&name=b','https://tlgrm.ru/stickers/a/../b','x'.repeat(65)]) {
    assert.equal(packName(url),null);
  }
  assert.equal(packName('sozvon-stickers://addstickers?set=shlya_2',true),'shlya_2');
});

test('число и пути картинок извлекаются только из проверенной карточки', () => {
  assert.equal(describe(html,'shlya_2').count,40);
  for (const invalid of [html.replace(id,'../x'),html.replace('40','121'),html.replace('shlya','other'),html.replace('false','true'),html.replace('1.webp','a.webp')]) {
    assert.throws(() => describe(invalid,'shlya_2'));
  }
});

test('нельзя сохранить неполный набор и перейти на другой хост', async t => {
  t.mock.method(global,'fetch',async (url,options) => {
    assert.equal(options.redirect,'error');
    assert.equal(new URL(url).origin,'https://tlgrm.ru');
    return new Response(url.endsWith('shlya_2') ? html : '<html>oops</html>');
  });
  await assert.rejects(loadPack('shlya_2'),/Некорректный файл/);
  await assert.rejects(loadPack('https://t.me/addstickers/shlya_2'),/Некорректное имя/);
});

test('ссылку получает один раз готовое окно, tg остаётся за Telegram', () => {
  const app = new EventEmitter();
  const ipc = Object.assign(new EventEmitter(), { handle() {} });
  const result = [];
  registerPacks(app,ipc,slug => { if (slug) result.push(slug); });
  app.emit('second-instance',{},['app','tg://addstickers?set=other']);
  app.emit('second-instance',{},['app','sozvon-stickers://addstickers?set=one']);
  assert.deepEqual(result,[]);
  ipc.emit('stickers:ready');
  ipc.emit('stickers:ready');
  app.emit('open-url',{ preventDefault() {} },'sozvon-stickers://addstickers?set=two');
  ipc.emit('stickers:ready');
  assert.deepEqual(result,['one','two']);
});

test('кнопка расширения открывает отдельный протокол, ссылка Telegram сохраняется', () => {
  let added;
  const original = { href:'tg://addstickers?set=shlya_2', after(node) { added = node; } };
  const document = { querySelector:() => original, getElementById:() => added, createElement:() => ({style:{}}) };
  const script = fs.readFileSync(require.resolve('../extensions/stickers/button.js'),'utf8');
  require('node:vm').runInNewContext(script,{ document, location:{ pathname:'/stickers/shlya_2' } });
  assert.equal(added.href,'sozvon-stickers://addstickers?set=shlya_2');
  assert.equal(original.href,'tg://addstickers?set=shlya_2');
});
