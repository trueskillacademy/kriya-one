function c(e,n,o){e.addEventListener(n,t=>o(t))}function a(e,n,o,t={}){return e.dispatchEvent(new CustomEvent(n,{detail:o,bubbles:!0,composed:!0,...t}))}export{c as a,a as b};
