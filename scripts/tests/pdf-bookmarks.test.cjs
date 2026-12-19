const {test}=require("node:test");
const assert=require("node:assert/strict");
const modulePromise=import("../../app/frontend/src/services/pdfBookmarks.js");

function storage(t) {
  const rows=new Map();
  const prior=Object.getOwnPropertyDescriptor(global,"localStorage");
  Object.defineProperty(global,"localStorage",{configurable:true,value:{
    getItem:key=>rows.get(key)??null,
    setItem:(key,value)=>rows.set(key,value),
    removeItem:key=>rows.delete(key)
  }});
  t.after(()=>{
    if (prior) Object.defineProperty(global,"localStorage",prior);
    else delete global.localStorage;
  });
  return rows;
}

test("PDF bookmarks are independent of resume, document title and other files",async t=>{
  const rows=storage(t);
  const {readBookmarks,saveBookmarks}=await modulePromise;
  assert.equal(readBookmarks("a",10).resume,null);
  assert.equal(rows.size,0);
  const marks=new Map([[2,"Volume controls"],[5,""]]);
  assert.ok(saveBookmarks("a",{marks,resume:8}));
  assert.deepEqual(readBookmarks("a",10),{marks,resume:8});
  assert.deepEqual(readBookmarks("b",10),{marks:new Map(),resume:null});
  assert.deepEqual(readBookmarks("a",4),{marks:new Map([[2,"Volume controls"]]),resume:null});
  saveBookmarks("a",{marks,resume:null});
  assert.deepEqual(readBookmarks("a",10),{marks,resume:null});
  saveBookmarks("a",{marks:new Map()});
  assert.equal(rows.size,0);
});

test("bad entries and unavailable browser storage cannot block reading",async t=>{
  const rows=storage(t);
  const {readBookmarks,saveBookmarks}=await modulePromise;
  saveBookmarks("a",{marks:new Map([[0,"bad"],[1.5,"bad"],[2,3],[3,"a".repeat(150)]]),resume:-1});
  assert.deepEqual(readBookmarks("a",10),{marks:new Map([[3,"a".repeat(100)]]),resume:null});
  rows.set([...rows.keys()][0],"{");
  assert.ok(readBookmarks("a",10).error);
  Object.defineProperty(global,"localStorage",{configurable:true,get(){throw Error("disabled");}});
  assert.ok(readBookmarks("a",10).error);
  assert.equal(saveBookmarks("a",{marks:new Map(),resume:2}),false);
});
