function o(r,n="none"){if(!r)return n;let e=r.trim();return/^#[0-9a-f]{3,8}$/iu.test(e)||/^rgba?\([\d\s.,%]+\)$/iu.test(e)||e==="none"?e:e==="transparent"?"none":n}export{o as a};
