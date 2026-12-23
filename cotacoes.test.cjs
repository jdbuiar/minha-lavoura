const fs=require('node:fs');
const vm=require('node:vm');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const html=fs.readFileSync(path.resolve(__dirname,'index.html'),'utf8');
const [prices,app,mod]=Array.from(html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g),m=>m[1]);
const client=app.slice(app.indexOf('window.loadPrices='),app.indexOf('function closeMarket'));
const formats=app.slice(app.indexOf('const dateLabel='),app.indexOf('const blank='));
function setup(cache=null){
 const nodes={'price-content':{},'price-refresh':{},'price-status':{classList:{toggle(){}}},'price-list':{},
  'price-product':{value:'soja'},'price-quantity':{valueAsNumber:1,validity:{valid:true}},
  'price-unit':{},'price-total':{},'price-basis':{}};
 const listeners={};
 class TestDate extends Date{
  static now(){return Date.parse('2026-12-23T15:00:00Z')}
  constructor(...args){super(...(args.length?args:['2026-12-23T15:00:00Z']))}
 }
 const mock={nodes,cache,calls:0,reply:null,wait:0,listeners,
  addEventListener:(event,fn)=>listeners[event]=fn,
  document:{hidden:false,addEventListener:(event,fn)=>listeners[event]=fn,getElementById:key=>nodes[key]},
  localStorage:{getItem:()=>mock.cache,setItem:(key,val)=>{assert.equal(key,'minha-lavoura:cotacoes:v1');mock.cache=val}},
  setTimeout:(fn,n)=>{mock.abort=fn;mock.wait=n;return 1},clearTimeout:()=>{},
  setInterval:(fn,ms)=>{listeners.interval=fn;listeners.intervalMs=ms},
  AbortController,Date:TestDate,
  quoteFallback(signal){return mock.sb.from('cotacoes').select('id,cents,data').abortSignal(signal)},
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
const sample=(id,cents=12345,data='2026-12-22')=>({id,cents,data});
test('todas as 23 referências, com formatos e unidades corretos',async()=>{
 const c=setup();
 c.reply=()=>({data:c.catalogPrices.map(([id])=>sample(id,12345,c.priceDay()))});
 await c.loadPrices();
 assert.match(c.nodes['price-status'].textContent,/23 de 23/);
 assert.equal(c.nodes['price-list'].innerHTML.match(/class="row"/g).length,23);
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
 assert.equal(c.board.soja.cents,16305);
 assert.equal(c.board.arroz.cents,8063);
 assert.equal(Object.keys(c.board).length,23);
});
test('resposta parcial preserva os demais produtos e impede retrocesso de data',async()=>{
 const c=setup();
 c.reply=()=>({data:[sample('soja',15000),sample('soja',1,'2026-12-21'),sample('milho',6000)]});
 await c.loadPrices();
 assert.match(c.nodes['price-status'].textContent,/2 de 23 referências/);
 assert.equal(c.board.soja.cents,15000);
 assert.match(c.nodes['price-list'].innerHTML,/Referência fixa de 22\/12\/2026/);
 c.reply=()=>({data:[sample('milho',6200),sample('soja',1,'2026-12-21')]});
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
 assert.match(c.nodes['price-list'].innerHTML,/Cotação de 22\/12\/2026/);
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

test('boletim brasileiro funciona com a segunda fonte indisponível',async()=>{
 const c=setup();
 c.fetch=async()=>({ok:true,json:async()=>({consultado:'2026-12-23T08:17:00-03:00',confirmados:['soja'],rows:[sample('soja',16400),sample('milho',6800)]})});
 await c.loadPrices();
 assert.equal(c.calls,0);assert.equal(c.board.soja.cents,16400);
 assert.equal(c.priceState.received.size,1);assert.equal(c.priceState.error,false);
 assert.match(c.priceLabel('milho',c.priceDay()),/Última disponível/);
 assert.match(c.nodes['price-status'].textContent,/Boletim de/);
});
function farm(){
 let n=0;
 const nodes=new Map();
 const get=key=>{
  if(!nodes.has(key))nodes.set(key,{showModal(){},replaceChildren(){},focus(){},classList:{toggle(){}}});
  return nodes.get(key);
 };
 const ctx=vm.createContext({document:{querySelector:get,addEventListener(){}},window:{matchMedia:()=>({matches:false,addEventListener(){}}),addEventListener(){}},
  crypto:{randomUUID:()=>String(++n)},setInterval(){},localStorage:{getItem:()=>null}});
 Object.assign(ctx,ctx.window);ctx.window=ctx;
 vm.runInContext(prices+'\n'+app+'\nmodel=blank();upgradeModel();Object.assign(window,{model,fieldResult,action,render,farmScreen,day,cropReference,farmCsv,post:v=>submit(v)});',ctx);
 const a=ctx.window;
 a.model.fields.push({id:'a',area:5,crop:'Soja',season:'2026/27',name:'Norte',yield:200,yieldUnit:'sacas'});
 a.model.fields.push({id:'b',area:2,crop:'Milho',season:'2026/27',name:'Sul',yield:300,yieldUnit:'sacas'});
 return a;
}
test('colheita, entrega, venda, despesa e estoque físico ficam separados',()=>{
 const a=farm(),m=a.model;
 a.action('farm:harvest');a.post({field:'a',date:a.day(),qty:'150'});
 m.deals.push({id:'d1',field:'a',qty:50,type:'Venda',delivered:true},{id:'d2',field:'a',qty:20,type:'Venda'});
 m.entries.push({field:'a',amount:-15000,category:'Insumos'},{field:'b',amount:-99999},{amount:-500},{deal:'d1',amount:200000,paid:true},{deal:'d2',amount:90000});
 const r=a.fieldResult(m.fields[0]);
 assert.equal(r.cost,15000);assert.equal(r.costHa,3000);assert.equal(r.revenue,290000);assert.equal(r.received,200000);
 assert.equal(r.balance,275000);assert.equal(r.stock,100);assert.equal(r.available,80);assert.equal(r.perHa,30);assert.equal(m.fields[0].yield,200);
 assert.match(a.farmScreen(),/Desempenho por talhão/);
 assert.match(a.farmCsv(),/Norte;|Norte"/);assert.equal(a.farmCsv().split('\r\n').length,3);
});
test('chuva sem duplicidade e consumo sem estoque negativo ou nova despesa',()=>{
 const a=farm(),m=a.model;
 const v={field:'a',date:a.day(),mm:'12.5'};
 a.action('farm:rain');a.post(v);
 a.action('farm:rain');assert.throws(()=>a.post(v),/medição/);
 a.action('farm:rain:'+m.rain[0].id);a.post({...v,mm:'13'});assert.equal(m.rain.length,1);assert.equal(m.rain[0].mm,13);
 m.supplies.push({id:'s',name:'Semente',stock:3,unit:'kg'});
 a.action('farm:use');assert.throws(()=>a.post({...v,supply:'s',qty:'4'}),/estoque/);
 a.post({...v,supply:'s',qty:'2.25'});assert.equal(m.supplies[0].stock,0.75);assert.equal(m.entries.length,0);
});
test('concluir e reabrir tarefa atualiza o caderno sem duplicar o registro',()=>{
 const a=farm(),m=a.model;
 a.action('farm:task');a.post({field:'a',date:a.day(),name:'Vistoria',owner:''});
 const toggle=()=>{a.action('farm:done:'+m.tasks[0].id);a.post({})};
 toggle();assert.equal(m.notes.length,1);toggle();assert.equal(m.notes.length,0);toggle();assert.equal(m.notes.length,1);
 assert.equal(a.cropReference('Arroz').unit,'sacas');
});

test('coletor aceita a unidade e a região corretas e preserva o último boletim',()=>{
 const file=path.resolve(__dirname,'.github','workflows','cotacoes.yml');
 if(!fs.existsSync(file))throw Error('O coletor de cotações não está no pacote.');
 const js=fs.readFileSync(file,'utf8').split("node <<'NODE'")[1].split("const fs=require('node:fs');")[0];
 const ctx=vm.createContext({});
 vm.runInContext(js+'\nthis.parse=parseMarket;this.merge=reconcile;',ctx);
 const feed=(titulo,unit,valores,slug='feijao')=>({tabelas:[{titulo,secao:{slug},data:'2026-12-22 18:49:00',
  colunas:slug==='trigo'?['Data','Região',unit]:['Região',unit],valores}]});
 const today='2026-12-23';
 const beans=feed('Preços do Feijão Carioca - Peneira 12 e/ou Notas 9 ou Superior - CEPEA/CNA','R$/sc 60 kg',[['São Paulo','394,00'],['Itapeva','369,64']]);
 assert.equal(ctx.parse(beans,'feijao',today)[0].cents,36964);
 const change=(a,b)=>JSON.parse(JSON.stringify(beans).replace(a,b));
 assert.equal(ctx.parse(change('60 kg','50 kg'),'feijao',today).length,0);
 assert.equal(ctx.parse(change('369,64','s/ cotação'),'feijao',today).length,0);
 assert.equal(ctx.parse(change('2026-12-22','2027-01-01'),'feijao',today).length,0);
 const wheat=feed('Preço Médio do Trigo Cepea/Esalq','R$/t',[['22/12/2026','Paraná','1.598,13']],'trigo');
 assert.equal(ctx.parse(wheat,'trigo',today)[0].cents,9589);
 const rice={tabelas:[{titulo:'Indicador Arroz em Casca',secao:{slug:'arroz'},
  colunas:{290:'Data',291:'Valor R$/ Saca de 50 kg'},valores:{1:{290:'22/12/2026',291:'80,63'}}}]};
 assert.equal(ctx.parse(rice,'arroz',today)[0].cents,8063);
 const old=sample('soja',16800,today);
 assert.throws(()=>ctx.merge([old],[sample('soja',16400)],new Date()),/Sem cotações/);
});
