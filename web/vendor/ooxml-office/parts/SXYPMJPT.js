var s=new Set,l=new Set,d=(e,t)=>(e.add(t),()=>{e.delete(t)});function u(e,...t){let o=new Set(e);for(let r of t)for(let c of r)for(let n of c())n&&!n.includes("<")&&o.add(n);return[...o].join(`

`)}function f(e){return d(l,e)}function i(){return u([],s)}export{f as a,i as b};
