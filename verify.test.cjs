const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const read = path => readFileSync(join(__dirname, path), "utf8");
const inline = path => [...read(path).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1]).filter(source => source.trim());
const [, bank, app] = inline("app.html");
const appApi = new vm.Script(app.replace(/\}\)\(\);\s*$/, `
  window.api = {C, S, P, cleanProgress, mergeProgress, watch, flush, firebaseInit, resetDeviceProgress,
    record, persist, loadProfile, startTest, startModule2, finishModule, renderSheet, renderTest, scoreBlock, modeCard, choiceLabel,
    gridOk, run:()=>T, ignoreRoute:()=>{route=()=>{};}};
})();`));
const adminApi = new vm.Script(read("admin.js").replace('if (!window.firebase || !window.FIREBASE_CONFIG)', `
  window.api = {summarize, detail, render, isRight, setUsers: rows=>{users=rows;}};
  return;
  if (!window.firebase || !window.FIREBASE_CONFIG)`));
const grader = new vm.Script(read("grid-grading.js"));
const loadBank = new vm.Script(bank);
const loadAdminBank = new vm.Script(read("admin-data.js"));
const plain = value => JSON.parse(JSON.stringify(value));

function element(){
  const listeners = new Map(), children = new Map();
  return {
    hidden:false, innerHTML:"", style:{}, dataset:{},
    classList:{toggle(){}},
    addEventListener(type, fn){ listeners.set(type, [...listeners.get(type) || [], fn]); },
    emit(type, e){ for (const fn of listeners.get(type) || []) fn(e); },
    querySelector(key){ if (!children.has(key)) children.set(key, element()); return children.get(key); },
    querySelectorAll(){ return []; },
    getBoundingClientRect(){ return {top:0}; }
  };
}

function browser({firebase, admin = false} = {}){
  const window = {addEventListener(){}}, intervals = new Map(), timeouts = new Map(), store = new Map();
  const group = element();
  const tabs = [{focus(){}, click(){}}, {focus(){}, click(){}}];
  group.querySelectorAll = () => tabs;
  const document = Object.assign(element(), {
    readyState:"loading", visibilityState:"visible", activeElement:tabs[0], modal:null,
    documentElement:{classList:{contains:()=>false}},
    getElementById(id){ return id === "modal" ? this.modal : ["sync","transfer","timer"].includes(id) ? null : this.querySelector("#" + id); },
    removeEventListener(){},
    querySelectorAll(selector){ return selector === ".worlds, .seg" ? [group] : []; }
  });
  let serial = 0, now = 1000;
  const sandbox = vm.createContext({
    window, document, firebase, crypto:webcrypto, addEventListener:window.addEventListener,
    localStorage:{getItem:key=>store.get(key) || null, setItem:(key,value)=>store.set(key,value), removeItem:key=>store.delete(key)},
    Date:class extends Date { static now(){ return now; } },
    matchMedia:()=>({matches:false}), MutationObserver:class {observe(){}},
    setTimeout:fn=>{ timeouts.set(++serial,fn); return serial; }, clearTimeout:id=>timeouts.delete(id),
    setInterval:fn=>{ intervals.set(++serial,fn); return serial; }, clearInterval:id=>intervals.delete(id)
  });
  window.top = window.self = window;
  if (firebase) { window.firebase = firebase; window.FIREBASE_CONFIG = {}; }
  grader.runInContext(sandbox);
  (admin ? loadAdminBank : loadBank).runInContext(sandbox);
  (admin ? adminApi : appApi).runInContext(sandbox);
  return {api:window.api, window, document, intervals, timeouts, group, tabs, store, time:t=>{now=t;}};
}

const progress = (ans = {}, tests = []) => ({ans, tests});
const answer = (n, ts, c = 0) => ({n, ts, c});
const result = (d, other = {}) => ({d, n:1, s:0, w:"math", ...other});

test("all scripts parse and both banks contain the same 2,650 unique items", () => {
  for (const name of ["index.html","app.html","admin.html"]) inline(name).forEach(source => new vm.Script(source));
  for (const name of ["admin-data.js","admin.js","grid-grading.js"]) new vm.Script(read(name));
  const {window:{QUESTIONS}} = browser();
  const {window:{QDATA}} = browser({admin:true});
  assert.equal(QUESTIONS.length, 2650);
  assert.equal(new Set(QUESTIONS.map(q=>q.id)).size, QUESTIONS.length);
  assert.deepEqual(plain(QUESTIONS.map(q=>[q.id,q.subject,q.domain,q.topic,q.difficulty,q.type,q.q,q.choices || [],q.answer,q.answer_display || "",q.exp.ru])), plain(QDATA));
  assert.ok(QUESTIONS.every(q=>q.type === "grid" || (q.choices.length === 4 && new Set(q.choices).size === 4 && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < 4)));
  for (const pt of [1,2]) for (const subject of ["math","english"]) for (const mod of [1,2]) {
    const positions = QUESTIONS.filter(q=>q.pt === pt && q.subject === subject && q.mod === mod).map(q=>q.pos).sort((a,b)=>a-b);
    assert.deepEqual(plain(positions), Array.from({length:subject === "math" ? 27 : 33}, (_,i)=>i+1));
  }
});

test("shared grading accepts all 304 grid items and rejects malformed grouping and inexact integers", () => {
  const {api, window:{QUESTIONS}} = browser();
  const admin = browser({admin:true}).api;
  const grid = QUESTIONS.filter(q=>q.type === "grid");
  assert.equal(grid.length, 304);
  for (const q of grid) for (const display of q.answer_display.split(" or ")) {
    assert.ok(api.gridOk(q, display), `${q.id}: ${display}`);
    assert.ok(admin.isRight({type:"grid",ans:q.answer}, display));
  }
  for (const [key, input, expected] of [
    [12800,"12,800",true], [12800,"12,80,0",false], [12,"1,2",false], [1.2,"1,2",true],
    [12,"12.001",false], [12,"12",true], [2/3,".667",true], [2/3,"2/3",true],
    [0,"",false], [0,"3/0",false], [-4,"−4",true], [125,"$125",true], [50,"50%",true]
  ]) {
    assert.equal(api.gridOk({answer:key}, input), expected, input);
    assert.equal(admin.isRight({type:"grid",ans:key}, input), expected, input);
  }
});

test("sync converges by attempts then timestamp; tests dedupe by stable ID, not completion time", () => {
  const {api} = browser();
  const local = api.cleanProgress(progress({1:answer(1,20),2:answer(3,20)}, [result(20),result(30,{id:"one"})]));
  const remote = api.cleanProgress(progress({1:answer(1,30,1),2:answer(2,30,1)}, [result(20),result(30,{id:"two"})]));
  const merged = api.mergeProgress(local, remote);
  assert.deepEqual(plain(merged), plain(api.mergeProgress(remote,local)));
  assert.equal(merged.ans[1].c, 1);
  assert.equal(merged.ans[2].n, 3);
  assert.deepEqual(plain(merged.tests.map(x=>x.id)), ["legacy-20","one","two"]);
});

test("Firebase listens for metadata; first server snapshot queues history and same-count answer differences", async () => {
  let changeUser, deliver, options, written, current;
  const doc = {onSnapshot(opts, next){options=opts; deliver=next; return ()=>{};}};
  const snap = (raw, fromCache = false) => ({data:()=>raw, exists:true, metadata:{hasPendingWrites:false,fromCache}});
  const user = {uid:"student", email:"student@example.invalid", emailVerified:true};
  const firebase = {
    initializeApp(){},
    auth:()=>({currentUser:user, onAuthStateChanged:fn=>{changeUser=fn;}}),
    firestore:()=>({collection:()=>({doc:()=>doc}), runTransaction:fn=>fn({get:async()=>snap(current), set:(ref,data)=>{written=data;}})})
  };
  const {api, store} = browser({firebase});
  api.ignoreRoute();
  store.set("satm1000:v2:u:student", JSON.stringify(progress({1:answer(1,20,1)}, [result(20)])));
  assert.ok(api.firebaseInit());
  changeUser(user);
  assert.equal(options.includeMetadataChanges, true);
  current = {...progress({1:answer(1,10)}, []), email:user.email};
  deliver(snap(current, true));
  assert.equal(api.C.ready, false);
  assert.equal(api.C.pending, null);
  deliver(snap(current));
  assert.equal(api.C.ready, true);
  assert.equal(api.C.pending.tests.length, 1);
  current = {...current, ...progress({2:answer(3,30)}, [result(30)])};
  await api.flush();
  assert.deepEqual(Object.keys(written.ans), ["1","2"]);
  assert.equal(written.tests.length, 2);
  assert.equal(written.updated, 30);
});

test("empty and already-synced profiles do not queue writes; history alone does", () => {
  for (const [local, remote, expected] of [
    [progress(),progress(),false],
    [progress({1:answer(1,20)}),progress({1:answer(1,20)}),false],
    [progress({},[result(20)]),progress(),true]
  ]) {
    const {api} = browser();
    api.ignoreRoute();
    Object.assign(api.S, api.cleanProgress(local));
    api.C.ref = {};
    api.watch(api.C.ref, next=>next(true,remote,false,false));
    assert.equal(Boolean(api.C.pending), expected);
  }
});

test("local reset does not write or immediately reload cloud state; next answer merges with the account", async () => {
  const {api,time,store} = browser();
  api.ignoreRoute();
  const remote = progress({1:answer(2,100)}, [result(100)]);
  let deliver, written;
  api.C.ref = {write: async update=>{written=update(remote);}};
  api.watch(api.C.ref, next=>{deliver=next;});
  deliver(true,remote,false,false);
  api.resetDeviceProgress();
  deliver(true,remote,false,false);
  assert.deepEqual(Object.keys(api.S.ans), []);
  assert.deepEqual(JSON.parse(store.get("satm1000:v2:guest")).tests, []);
  await api.flush();
  assert.equal(written, undefined);
  time(9000);
  api.record({id:1,type:"mc"}, true, 1);
  await api.flush();
  assert.equal(written.ans[1].n, 3);
  assert.equal(written.tests.length, 1);
  assert.equal(written.updated, 9000);
});

test("timer dismissal and stale module callbacks cannot submit a test twice", () => {
  const {api,document,intervals,time} = browser();
  api.startTest("quick");
  let removed = false;
  document.modal = {remove(){removed=true; document.modal=null;}};
  time(api.run().mods[0].end + 1);
  for (const tick of intervals.values()) tick();
  assert.ok(removed);
  assert.equal(api.run().phase, "done");
  assert.equal(api.S.tests.length, 1);
  assert.equal(api.S.tests[0].id, api.run().id);
  api.finishModule();
  assert.equal(api.S.tests.length, 1);
  api.startTest("math");
  api.finishModule();
  api.finishModule();
  assert.equal(api.run().phase, "between");
  api.startModule2();
  assert.equal(api.run().mods.length, 2);
  assert.equal(api.run().phase, "run");
});

test("practice labels keep answer text; shortcuts defer to controls, dialogs and subject arrows", () => {
  const {api,window,document,group} = browser();
  const q = window.QUESTIONS[0];
  Object.assign(api.P,{list:[q, window.QUESTIONS[2]],idx:0});
  api.renderSheet();
  assert.match(document.getElementById("sheet").innerHTML, /class="ct">/);
  assert.deepEqual(choiceNames(document.getElementById("sheet")), ["A: -7", "B: 7", "C: 35", "D: 21/5"]);
  api.P.picked = q.answer;
  const event = key=>({key,target:{closest:()=>null},preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;}});
  const enter = event("Enter");
  enter.target.closest = selector => selector.includes("button") ? {} : null;
  document.emit("keydown",enter);
  assert.equal(enter.defaultPrevented, undefined);
  assert.equal(api.P.checked,false);
  document.modal = {};
  document.emit("keydown",event("Enter"));
  assert.equal(api.P.checked,false);
  document.modal = null;
  document.emit("keydown",event("Enter"));
  assert.equal(api.P.checked,true);
  const arrow = event("ArrowRight");
  group.emit("keydown",arrow);
  assert.ok(arrow.defaultPrevented && arrow.stopped);
  document.emit("keydown",arrow);
  assert.equal(api.P.idx,0);
});

function choiceNames(element){
  return [...element.innerHTML.matchAll(/data-c="\d+"[^>]* aria-label="([^"]*)"/g)].map(match => match[1]);
}

test("test choices name their options independently of KaTeX; all bank labels remove TeX syntax", () => {
  const {api,window,document} = browser();
  api.startTest("quick");
  api.run().mods[0].ids = [1];
  api.renderTest();
  assert.deepEqual(choiceNames(document.getElementById("view-test")), ["A: -7", "B: 7", "C: 35", "D: 21/5"]);
  api.S.lang = "en";
  assert.equal(api.choiceLabel(0, "good & \"clear\""), "A: good &amp; &quot;clear&quot;");
  assert.equal(api.choiceLabel(1, "\\(x < -4\\)"), "B: x &lt; -4");
  assert.equal(api.choiceLabel(2, "\\(4\\sqrt{2}\\)"), "C: 4 times square root of 2");
  assert.equal(api.choiceLabel(2, "\\(\\frac{4}{\\sqrt{3}}\\)"), "C: 4/(square root of 3)");
  assert.equal(api.choiceLabel(3, "\\(x^{18}\\)"), "D: x to the power of 18");
  assert.equal(api.choiceLabel(3, "\\(x^{\\frac{4}{3}}\\)"), "D: x to the power of (4/3)");
  for (const q of window.QUESTIONS) for (const [i, c] of (q.choices || []).entries()) {
    assert.doesNotMatch(api.choiceLabel(i, c), /\\[a-z()]+|[{}^]/i, c);
  }
});

test("only actual progress queues an activity write; nested records are sanitized and scores escaped", async () => {
  const {api,window,time} = browser();
  let written;
  Object.assign(api.C,{ref:{write:async f=>{written=f(null);}},ready:true});
  api.P.list = [window.QUESTIONS[0]];
  api.renderSheet();
  api.persist();
  assert.equal(api.C.pending,null);
  time(5000);
  api.record(window.QUESTIONS[0],false,0);
  await api.flush();
  assert.equal(written.updated,5000);
  const bad = api.cleanProgress({
    ans:{1:answer(2,123),2:null,3:{c:1,n:"wrong"},invalid:{c:1,n:1}},
    tests:[null,result(20,{sc:{m:"<score>"},q:[1],a:[99],t:["wrong"],mk:[0]}),result(30,{n:0})]
  });
  assert.deepEqual(Object.keys(bad.ans),["1"]);
  assert.equal(bad.tests.length,1);
  assert.equal(bad.tests[0].sc,undefined);
  assert.deepEqual(plain(bad.tests[0].a),[null]);
  assert.deepEqual(plain(bad.tests[0].t),[0]);
  assert.deepEqual(plain(bad.tests[0].mk),[1]);
  assert.match(api.scoreBlock(result(20,{sc:{m:"<score>"}})), /&lt;score&gt;/);
});

test("dashboard uses section-length tests for estimates and only practice for recent mistakes", () => {
  const {api,document} = browser({admin:true});
  const user = api.summarize("one", progress({1:answer(1,1000),2:{...answer(1,1000),x:1}}, [
    result(10,{w:"full",sc:{m:500,rw:500}}),
    result(20,{mode:"quick",sc:{m:800}}),
    result(30,{mode:"quick",w:"english",sc:{rw:800}})
  ]));
  assert.equal(user.est,1000);
  assert.equal(api.summarize("two",progress({},[result(20,{mode:"quick",sc:{m:800}})])).est,null);
  const detail = api.detail(user).split("Последние ошибки в практике")[1].split("Пробные тесты")[0];
  assert.match(detail, /#1 /);
  assert.doesNotMatch(detail, /#2 /);
  api.setUsers([user,user]);
  api.render();
  assert.match(document.getElementById("app").innerHTML, /<th data-k="name"[^>]*><button type="button"/);
  assert.match(document.getElementById("app").innerHTML, /aria-label="Разбор задачи №1"/);
  assert.match(api.detail(user), /<button type="button"[^>]*aria-label="Разбор теста №1"/);
});

test("README and learner card distinguish answer time from total time and document rule deployment", () => {
  const {api} = browser();
  for (const language of ["ru","en"]) {
    api.S.lang = language;
    assert.match(api.modeCard("full"), /2:14.*2:24/);
  }
  assert.match(read("README.md"), /2 ч 14 мин на ответы, до 2 ч 24 мин/);
  assert.match(read("README.md"), /Firebase Console.+замените `ADMIN_EMAIL`/);
  assert.match(read("README.md"), /`index\.html` \| Стартовая/);
  assert.match(read("README.md"), /`app\.html` \| Тренажёр/);
});
