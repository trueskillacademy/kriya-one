import{Ab as D}from"./M5ASCKRP.js";var L="http://www.w3.org/2000/svg";function z(t,r){let n=t.ownerDocument.createElementNS(L,"path");return n.setAttribute("fill","none"),n.setAttribute("stroke-linecap","round"),n.setAttribute("stroke-linejoin","round"),n.setAttribute("d",r.map((p,c)=>`${c?"L":"M"}${p.x} ${p.y}`).join(" ")),t.append(n),n}function R(t,r,n,{inkReplayProgress:p,slideInkReplayTimeline:c}){let m=t.ownerDocument.defaultView;if(!m||!r.length)return;let o=c(r.map(({style:e})=>e)),w=r.map(e=>{let i=z(t,e.points);return i.setAttribute("stroke",/^#[\da-f]{3,8}$/iu.test(e.style.color)?e.style.color:"#000000"),i.setAttribute("stroke-width",String(Math.min(64,Math.max(.1,e.style.width)))),i.setAttribute("stroke-opacity",String(e.style.opacity)),i.setAttribute("pathLength","1"),i.setAttribute("stroke-dasharray","1"),i.setAttribute("visibility","hidden"),{path:i,sample:p(e.points,e.style.pointTimestamps)}}),l=o.reduce((e,i)=>Math.max(e,i.startOffsetMs+i.durationMs),0),a=0,d,u=0,h=!1,s=0,f=(e,i)=>{let S=o[e],g=S&&w[S.strokeIndex];if(!g)return;let T=g.sample?.(i)??i;g.path.setAttribute("visibility",T>0?"visible":"hidden"),g.path.setAttribute("stroke-dashoffset",String(1-T))},v=()=>{let e=o[s-1];for(;e&&a<e.startOffsetMs+e.durationMs;)f(s,0),s--,e=o[s-1];let i=o[s];for(;i&&a>=i.startOffsetMs+i.durationMs;)f(s,1),s++,i=o[s];i&&f(s,Math.max(0,(a-i.startOffsetMs)/i.durationMs)),n(a,l,h)},A=e=>{a=Math.min(l,a+e-u),u=e,h=a<l,d=h?m.requestAnimationFrame(A):void 0,v()},M=()=>{d!==void 0&&(m.cancelAnimationFrame(d),d=void 0),h=!1};return v(),{toggle(){h?M():(a===l&&(a=0),h=!0,u=m.performance.now(),d=m.requestAnimationFrame(A)),v()},seek(e){Number.isFinite(e)&&(a=Math.max(0,Math.min(l,e)),v())},dispose(){M(),t.remove()}}}var y;async function $(){return y??=await D()}function x(){if(!y)throw new Error("The ink tools are not loaded yet.");return y}var E=`/* The Draw tab's pointer surface over the pages, the lasso's selection, Ink Replay and the tab's own
   ribbon commands, added with the tab. */
.dve-ink-surface {
	position: absolute;
	left: 0;
	top: 0;
}
.dve-ink-lasso-box {
	position: absolute;
	box-sizing: border-box;
	border: 1px dashed var(--blue, #2b579a);
	pointer-events: none;
	z-index: 4;
}
.dve-ink-replay {
	position: absolute;
	left: 0;
	top: 0;
	pointer-events: none;
	overflow: visible;
	z-index: 5;
}
.dve-ink-replaying .dve-print-float[data-ink] {
	visibility: hidden;
}
.dve-canvas.dve-inking {
	position: relative;
}

/* The Draw tab's commands size to their captions, which wrap between words and never clip
   ("Mit Toucheingabe zeichnen" in German), as Excel's do. A caption wraps near 104 pixels, but
   never narrower than its longest word ("Freihandwiedergabe"). */
:is(.ribbon-group, .ribbon-overflow-panel) button.ribbon-large.dve-draw-command {
	width: auto;
	min-width: 52px;
}
:is(.ribbon-group, .ribbon-overflow-panel) button.dve-draw-command > span {
	min-width: min-content;
	max-width: 104px;
	overflow: visible;
	text-overflow: clip;
	overflow-wrap: normal;
}
.ribbon-popover.dve-add-pen-menu {
	grid-template-columns: minmax(120px, max-content);
	gap: 0;
	padding: 4px;
}
.dve-add-pen-item {
	min-height: 28px;
	padding: 6px 12px;
	border: 0;
	border-radius: 4px;
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;
}
.dve-add-pen-item:is(:hover, :focus-visible) {
	background: var(--accent-soft);
	outline: none;
}
`;function I(t){let r=t.getRootNode(),n=r instanceof ShadowRoot?r:(t.ownerDocument??document).head;if(n.querySelector("style[data-draw-surface]"))return;let p=document.createElement("style");p.dataset.drawSurface="",p.textContent=E,n.append(p)}function H(t,r,n,p){let c=t.getBoundingClientRect(),m=r.flatMap(a=>{let d=a.element.getBoundingClientRect(),u=d.width/(a.ink.width||1),h=d.height/(a.ink.height||1);return a.ink.strokes.map(s=>({points:x().inkPathPoints(s.path).map(f=>({x:d.left-c.left+t.scrollLeft+f.x*u,y:d.top-c.top+t.scrollTop+f.y*h})),style:{...s,width:s.width*u}}))}),o=document.createElementNS("http://www.w3.org/2000/svg","svg");o.classList.add("dve-ink-replay"),o.setAttribute("aria-hidden","true"),o.setAttribute("width",String(t.scrollWidth)),o.setAttribute("height",String(t.scrollHeight)),I(t),t.classList.add("dve-inking","dve-ink-replaying"),t.append(o);let w=()=>{o.remove(),t.classList.remove("dve-ink-replaying"),p()||t.classList.remove("dve-inking")},l=R(o,m,(a,d,u)=>{!u&&a>=d&&setTimeout(n,400)},x());if(!l){w();return}return l.toggle(),{replay:l,dispose:w}}var k,b=new Map;function N(t){let r=t.attrs.ink;if(!(typeof r!="string"||t.type.name!=="image")){if(!b.has(r)){b.size>63&&b.clear();let n;try{n=JSON.parse(r)}catch{n=void 0}b.set(r,n)}return b.get(r)}}function P(t){k={...t,inkOf:N}}function _(){if(!k)throw new Error("The Draw tab ran before it was loaded.");return k}export{$ as a,x as b,I as c,H as d,P as e,_ as f};
