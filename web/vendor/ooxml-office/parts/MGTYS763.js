function c(e){let n=new Uint8Array(e.reduce((t,r)=>t+r.length,0)),o=0;for(let t of e)n.set(t,o),o+=t.length;return n}export{c as a};
