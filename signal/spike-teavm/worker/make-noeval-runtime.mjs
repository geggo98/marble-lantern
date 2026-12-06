// Derives gen/runtime-noeval.js from TeaVM's Wasm GC runtime: the same file with every `new Function(...)`
// that TeaVM's JSO glue builds for itself replaced by an equivalent closure (workerd forbids code generation
// from strings), and with the module taken from options.module (workerd forbids WebAssembly.compile(bytes)).
import { readFileSync, writeFileSync } from "node:fs";
let s = readFileSync(new URL("./gen/signal-java.wasm-runtime.js", import.meta.url), "utf8");
function rep(from, to, label) {
  const i = s.indexOf(from);
  if (i < 0) throw new Error("anchor not found: " + label);
  s = s.slice(0, i) + to + s.slice(i + from.length);
}
function cut(startMarker, endMarker, replacement, label) {
  const i = s.indexOf(startMarker);
  const j = s.indexOf(endMarker, i);
  if (i < 0 || j < 0) throw new Error("anchor not found: " + label);
  s = s.slice(0, i) + replacement + s.slice(j);
}
rep("const s=J(e,n);", "const s=Promise.resolve(t.module);", "module");
cut("function F(e){", "function x(e,t,n){",
  'function F(e){let o=globalThis;for(const k of e.split(".")){o=o[k]}return o}' +
  'function D(e,t){const ks=e.split(".");let o=globalThis;for(let i=0;i<ks.length-1;i++){o=o[ks[i]]}o[ks[ks.length-1]]=t}', "F,D");
cut("function S(t,e){", "t.teavmJso={",
  'function S(fn,vararg){const n=fn.length;return function(...a){try{return vararg?fn(...a.slice(0,n-1),a.slice(n-1)):fn(...a.slice(0,n))}catch(e){j(e)}}}' +
  'function W(name,ctor){const f=function(marker,javaObject){return ctor.call(this,marker,javaObject)};Object.defineProperty(f,"name",{value:name});return f}', "S,W");
cut("defineMethod(e,t,n,r){", "defineStaticMethod(",
  'defineMethod(e,t,n,r){const m=n.length-1;e.prototype[t]=function(...a){try{return r?n(this,...a.slice(0,m-1),a.slice(m-1)):n(this,...a.slice(0,m))}catch(e){j(e)}}},', "defineMethod");
cut('const M=[];for(let e=0;e<32;++e){', "function e(e){return new Proxy",
  'for(let k2=0;k2<32;++k2){' +
  't.teavmJso["createFunction"+k2]=(...a)=>{const body=a[a.length-1];if(a.length===2&&a[0]==="str"&&body==="return str;"){return str=>str}throw new Error("createFunction"+k2+": code generation from strings is not available; args: "+a.map(String).join(" ; "))};' +
  't.teavmJso["bindFunction"+k2]=(e,...t)=>e.bind(null,...t);' +
  't.teavmJso["callFunction"+k2]=(fn,...a)=>{try{return fn(...a.slice(0,k2))}catch(e){x(e)}};' +
  't.teavmJso["callMethod"+k2]=(instance,method,...a)=>{try{return instance!==null?instance[method](...a.slice(0,k2)):F(method)(...a.slice(0,k2))}catch(e){x(e)}};' +
  't.teavmJso["construct"+k2]=(ctor,...a)=>{try{return new ctor(...a.slice(0,k2))}catch(e){x(e)}};' +
  't.teavmJso["arrayOf"+k2]=(...a)=>a.slice(0,k2)}}', "loop");
writeFileSync(new URL("./gen/runtime-noeval.js", import.meta.url), s);
console.log("new Function left:", (s.match(/new Function/g) || []).length);
