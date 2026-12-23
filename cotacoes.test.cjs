const fs=require('node:fs');
const vm=require('node:vm');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const html=fs.readFileSync(path.resolve(__dirname,'index.html'),'utf8');
const [prices,app,mod]=Array.from(html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g),m=>m[1]);
const client=mod.slice(mod.indexOf('window.loadPrices='),mod.indexOf('let usuario ='));
const formats=app.slice(app.indexOf('const dateLabel='),app.indexOf('const blank='));
function setup(cache=null){
 const nodes={'price-content':{},'price-refresh':{},'price-status':{classList:{toggle(){}}},'price-list':{},
  'price-product':{value:'soja'},'price-quantity':{valueAsNumber:1,validity:{valid:true}},
  'price-unit':{},'price-total':{},'price-basis':{}};
 const listeners={};
 class TestDate extends Date{
  constructor(...args){super(...(args.length?args:['2026-12-23T15:00:00Z']))}
 }
 const mock={nodes,cache,calls:0,reply:null,wait:0,listeners,
  addEventListener:(event,fn)=>listeners[event]=fn,
  document:{hidden:false,addEventListener:(event,fn)=>listeners[event]=fn,getElementById:key=>nodes[key]},
  localStorage:{getItem:()=>mock.cache,setItem:(key,val)=>{assert.equal(key,'minha-lavoura:cotacoes:v1');mock.cache=val}},
  setTimeout:(fn,n)=>{mock.abort=fn;mock.wait=n;return 1},clearTimeout:()=>{},
  setInterval:(fn,ms)=>{listeners.interval=fn;listeners.intervalMs=ms},
  AbortController,Date:TestDate,
  sb:{from(table){assert.equal(table,'cotacoes');return {select(cols){
   assert.equal(cols,'id,cents,data');return {abortSignal(sig){mock.calls++;return mock.reply(sig)}}
  }}}}
 };
 mock.window=mock;
 const ctx=vm.createContext(mock);
 vm.runInContext(prices+'\n'+formats+'\nconst $=sel=>nodes[sel.slice(1)];\n'+client+
  '\nObject.assign(window,{board,priceDay,priceState,priceLabel,updateEstimate,mergePrices,catalogPrices});',ctx);
 return mock;
}
const sample=(id,cents=12345,data='2026-12-10')=>({id,cents,data});
test('todas as dez cotações, com formatos e unidades corretos',async()=>{
 const c=setup();
 c.reply=()=>({data:c.catalogPrices.map(([id])=>sample(id,12345,c.priceDay()))});
 await c.loadPrices();
 assert.match(c.nodes['price-status'].textContent,/10 de 10/);
 assert.equal(c.nodes['price-list'].innerHTML.match(/class="row"/g).length,10);
 assert.equal(c.nodes['price-unit'].textContent,'Sacas de 60 kg');
 c.nodes['price-quantity'].valueAsNumber=2.5;
 c.updateEstimate();
 assert.match(c.nodes['price-total'].textContent,/308,63/);
 for(const [id,label] of [['arroz','Sacas de 50 kg'],['cebola','Sacas de 20 kg'],['cenoura','Quantidade em kg']]){
  c.nodes['price-product'].value=id;c.updateEstimate();assert.equal(c.nodes['price-unit'].textContent,label);
 }
 for(const v of [NaN,-1,0,Infinity,1e30]){
  c.nodes['price-quantity'].valueAsNumber=v;c.updateEstimate();assert.equal(c.nodes['price-total'].textContent,'—');
 }
});
test('datas inválidas, valores incorretos e produtos desconhecidos não substituem preços',()=>{
 const c=setup('invalido');
 const invalid=[null,{},sample('soja',1,'2027-02-30'),sample('soja',1,'9999-01-01'),sample('soja',1,'2026-11-31'),sample('soja',1,'2026-12-24'),
  sample('soja',1,'2026-12-12<script>'),sample('soja',1,'2026-12-07'),sample('__proto__'),sample('fake'),
  ...[0,-1,null,1.2,NaN,'abc',Infinity].map(x=>sample('arroz',x))];
 assert.equal(c.mergePrices(invalid).size,0);
 assert.equal(c.board.soja.cents,16691);
 assert.equal(c.board.arroz.cents,8102);
 assert.equal(Object.keys(c.board).length,10);
});
test('resposta parcial preserva os demais produtos e impede retrocesso de data',async()=>{
 const c=setup();
 c.reply=()=>({data:[sample('soja',15000),sample('soja',1,'2026-12-09'),sample('milho',6000)]});
 await c.loadPrices();
 assert.match(c.nodes['price-status'].textContent,/2 de 10 produtos/);
 assert.equal(c.board.soja.cents,15000);
 assert.match(c.nodes['price-list'].innerHTML,/Referência fixa de 08\/12\/2026/);
 c.reply=()=>({data:[sample('milho',6200),sample('soja',1,'2026-12-09')]});
 await c.loadPrices();
 assert.equal(c.board.soja.cents,15000);
 assert.equal(c.board.milho.cents,6200);
 assert.match(c.priceLabel('soja',c.priceDay()),/Última disponível/);
 const next=setup(c.cache);
 assert.equal(next.board.soja.cents,15000);
 assert.match(next.priceLabel('milho',c.priceDay()),/Última disponível/);
});
test('erro, resposta vazia, falha no armazenamento e recuperação',async()=>{
 const c=setup(JSON.stringify([sample('soja',17401)]));
 const first=c.cache;
 for(const reply of [()=>({error:'falha',data:[sample('soja',1)]}),()=>({data:[]}),()=>{throw Error('offline')}]){
  c.reply=reply; await c.loadPrices();
  assert.equal(c.nodes['price-refresh'].disabled,false);
  assert.match(c.nodes['price-status'].textContent,/Não foi possível/);
  assert.equal(c.board.soja.cents,17401);
  assert.equal(c.cache,first);
 }
 c.localStorage.setItem=()=>{throw Error('sem espaço')};
 c.reply=()=>({data:[sample('soja',13456)]});await c.listeners.online();
 assert.equal(c.board.soja.cents,13456);
 assert.equal(c.priceState.error,false);
});
test('consulta completa de preços antigos não aparece como cotação do dia',async()=>{
 const c=setup();
 c.reply=()=>({data:c.catalogPrices.map(([id])=>sample(id,10300))});
 await c.loadPrices();
 assert.match(c.nodes['price-status'].textContent,/Ainda não há cotações de hoje/);
 assert.match(c.nodes['price-list'].innerHTML,/Cotação de 10\/12\/2026/);
 assert.doesNotMatch(c.nodes['price-list'].innerHTML,/Hoje ·/);
 c.nodes['price-quantity'].valueAsNumber=12.5;
 c.nodes['price-product'].value='milho';
 c.reply=()=>({data:[sample('milho',5000,c.priceDay())]});
 await c.loadPrices();
 assert.equal(c.nodes['price-quantity'].valueAsNumber,12.5);
 assert.equal(c.nodes['price-product'].value,'milho');
 assert.match(c.nodes['price-total'].textContent,/625,00/);
});
test('só consulta com o painel visível, sem sobreposição nem travamento',async()=>{
 const c=setup();
 assert.equal(c.listeners.intervalMs,900000);
 c.document.hidden=true;await c.listeners.interval();assert.equal(c.calls,0);
 c.document.hidden=false;const pane=c.nodes['price-content'];delete c.nodes['price-content'];
 await c.listeners.visibilitychange();assert.equal(c.calls,0);
 c.nodes['price-content']=pane;
 c.reply=signal=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('abort'))));
 const a=c.listeners.visibilitychange();await c.listeners.interval();
 assert.equal(c.calls,1);assert.equal(c.wait,12000);assert.equal(c.nodes['price-refresh'].disabled,true);
 c.abort();await a;assert.equal(c.priceState.error,true);assert.equal(c.nodes['price-refresh'].disabled,false);
});
