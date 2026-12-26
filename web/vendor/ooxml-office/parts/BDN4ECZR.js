function p(r){return!r||r.alpha===1?r?.hex:`rgba(${[1,3,5].map(n=>Number.parseInt(r.hex.slice(n,n+2),16)).join(",")},${r.alpha})`}export{p as a};
