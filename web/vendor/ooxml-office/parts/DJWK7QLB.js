function d(n){let t=1,e=0;for(let l=0;l<n.length;l+=5552){let u=Math.min(l+5552,n.length);for(let o=l;o<u;o++)t+=n[o],e+=t;t%=65521,e%=65521}return(e<<16|t)>>>0}export{d as a};
