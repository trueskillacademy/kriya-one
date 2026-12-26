import{a as M,c as de}from"./X6XKJQDW.js";import{c as re}from"./OHA4GKEA.js";import{d as U}from"./RHALKP4H.js";import{a as ne,c as le,d as B,e as $}from"./NSPPK7W6.js";import{a as z,f as V,g as _,h as oe,i as R}from"./U5YOPDVN.js";import"./YEOP34HQ.js";import"./474C44DK.js";import"./57GBK7JX.js";import{a as ae}from"./YNWVAHHI.js";import"./UR26SD6S.js";import"./PBIJMI26.js";import"./DAHXTKHC.js";import"./EXRX5JVK.js";import"./5NIEIW5N.js";import"./DRFX7TJ4.js";import"./MUKL3WUU.js";import"./5UGP6TND.js";import"./BRCJI6ZE.js";import"./B7MZ43VG.js";import{d as I,e as te,j as ie}from"./UC7XIL4B.js";import"./BUQFVV62.js";import"./O3Y6374J.js";import"./Y7QWONCA.js";import"./PTNQ6PNH.js";import{$d as q,Ve as P,Yd as S,Zd as C,_d as E,ae as G,be as N,ce as J,de as Q,ee as X,fe as Z,ge as ee,q as D,r as Y,zd as j}from"./6EYUULWJ.js";import"./R3S24UN4.js";import{v as W}from"./WTQ3RKK6.js";import"./7RGBMJLA.js";import"./B6LLMZPT.js";import"./4GV2AGQD.js";import"./W6QK4MU5.js";import"./5PGFNYCC.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import"./7HGMCL2U.js";import"./RVD4IDIC.js";import"./5C7XULRA.js";import"./4LBHXTQ5.js";import"./VLHGUYIN.js";import"./KRM4QATO.js";import"./HWGFJOG4.js";import"./PFGR5Z5D.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./GTXINLME.js";function pe(t,o){let a=ne(t,"outlining");if(!a)return;let s,v=new Map,r=(c,p,d,f=p,w)=>{let x=oe(f,d,{type:"outline",key:c},{caption:p,name:p,inline:w==="inline",large:w==="large"});return v.set(c,{control:x,label:f}),x},b=Array.from({length:9},(c,p)=>[String(p+1),String(p+1)]),g=z("Show Level",[...b,["10","All Levels"]],c=>({type:"outline",key:"level",value:Number(c)})),m=z("Outline Level",[...b,["10","Body Text"]],c=>({type:"outline",key:"paragraphLevel",value:Number(c)}));v.set("paragraphLevel",{control:m,label:"Outline Level"});let u=document.createElement("label");return u.className="dve-outline-filter",u.append("Show Level",g),a.append(V("Outline Tools",R(_(r("promote","Promote","promote","Promote in Outline"),m,r("demote","Demote","demote","Demote in Outline")),_(r("up","Move Up","moveUp","Move Up in Outline"),r("down","Move Down","moveDown","Move Down in Outline"),r("expand","Expand","next"),r("collapse","Collapse","previous"))),R(u,r("format","Show Text Formatting","formatPainter",void 0,"inline"),r("firstLine","Show First Line Only","lineNumbers",void 0,"inline"))),V("Close",r("close","Close Outline View","close",void 0,"large"))),ie(a,o),$(t,"outlining","contextual",!1),B(t,"outlining"),U(t),{sync(c,p,d,{enabled:f,reasons:w,levels:x,paragraphLevel:L},e){g.value=String(c),m.value=L===void 0?"":String(L);for(let i of m.options)i.disabled=!x.has(Number(i.value));if(e!==s){s=e;for(let i of[g,m])for(let n of i.options)Number(n.value)<10&&(n.textContent=te(e,"outline.levelNumber",{level:n.value}))}for(let[i,{control:n,label:h}]of v){let l=i==="format"?p:i==="firstLine"?d:void 0;if(l!==void 0&&n.setAttribute("aria-pressed",String(l)),n.disabled=!f.has(i),n.disabled){let k=I(e,w.get(i)??"Unavailable for the current selection");n.title=k,n.setAttribute("aria-description",k)}else n.removeAttribute("aria-description"),n.title=I(e,h)}},dispose(){le(t)==="outlining"&&B(t,"view"),$(t,"outlining","contextual",!0),a.replaceChildren(),U(t)}}}var me={content:"outline.reason.trackedMoveContent",revisions:"outline.reason.trackedMoveRevisions",boundary:"outline.reason.trackedMoveBoundary"},se=t=>!!t.trackChanges||P(t.protection);function H(t){let{protection:o}=t.model;return t.editable&&(!o?.enforced||P(o))}function ve(t,o){return!!(o&&!(t.collaborating&&o.steps.some(a=>a instanceof W)))}function F(t,o,a,s){if(!H(o))return;let v="level"in s?X(t,o.model,a,s.level):Q(t,o.model,a,s.direction);return ve(o,v)?v:void 0}function ce(t,o,a,s,v){if(H(o))return se(o.model)||o.forcesTracking===!0?ee(t,a,s,v,{author:o.author||"Author",...o.revisionIds?{nextId:o.revisionIds}:{}}):G(t,a,s,v)}function fe(t,o,a,s,v){let r=new Set(["firstLine","format","close"]),b=new Map,g=new Set,m={enabled:r,reasons:b,levels:g,paragraphLevel:void 0};if(!s||(s.end>s.index+1&&r.add(v.has(s.id)?"expand":"collapse"),!H(o)))return m;let u=N(t,a);if(u.length){let p=u[0]?.level;u.every(d=>d.level===p)&&(m.paragraphLevel=p);for(let d=1;d<=S;d++)(u.every(f=>f.level===d)||F(t,o,u,{level:d}))&&g.add(d);g.size&&r.add("paragraphLevel")}for(let[p,d]of[["promote",-1],["demote",1]])u.some(f=>J(f,d))&&(F(t,o,u,{direction:d})?r.add(p):b.set(p,"outline.reason.sharedStyle"));let c=a[s.end]?.pos??t.doc.content.size;if(t.selection.to>=c)return m;for(let[p,d]of[["up",-1],["down",1]]){if(!q(a,s,d))continue;let f=se(o.model)||o.forcesTracking===!0?Z(t,a,s,d):void 0;f?b.set(p,me[f]):r.add(p)}return m}var be=`.dve-canvas[data-document-view='outline'] {
	background: var(--_dve-look-card, var(--surface));
	padding: clamp(0.75rem, 3vw, 2rem);
}
/* Outline has no page to measure, so no ruler, as in Word. */
[data-document-view='outline'] > .dve-ruler {
	display: none;
}
[data-document-view='outline'] > .dve-paper {
	width: calc(100% / var(--dve-zoom, 1)) !important;
	min-height: 0 !important;
	padding: 0 !important;
	column-count: auto !important;
	box-shadow: none;
}
[data-document-view='outline'] > :is(.dve-header-footer-slot, .dve-notes-container),
[data-document-view='outline'] .ProseMirror > .dve-outline-hidden {
	display: none !important;
}
[data-document-view='outline'] .ProseMirror > p.dve-outline-block {
	position: relative;
	margin-inline-start: min(var(--dve-outline-indent), 24%) !important;
	padding-inline-start: 1.25rem;
	overflow-wrap: anywhere;
}
[data-document-view='outline'] .ProseMirror > table.dve-outline-block {
	max-inline-size: 100%;
}
.dve-outline-marker {
	position: absolute;
	inset-block-start: 0.12em;
	inset-inline-start: 0;
	display: grid;
	place-items: center;
	box-sizing: border-box;
	width: 0.85rem;
	height: 0.85rem;
	font:
		12px/1 system-ui,
		sans-serif;
	text-indent: 0;
	pointer-events: none;
}
.dve-outline-marker:not([data-marker='bullet']) {
	border: 1px solid currentColor;
	border-radius: 2px;
}
.dve-outline-marker[data-marker='plus']::before {
	content: '+';
}
.dve-outline-marker[data-marker='minus']::before {
	content: '\u2212';
}
.dve-outline-marker[data-marker='bullet']::before {
	content: '\u2022';
}
[data-outline-first-line] .dve-outline-block[data-outline-body] {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 1;
	overflow: hidden;
}
[data-outline-plain]
	.ProseMirror
	:is(.dve-outline-block, .dve-outline-block :not(.dve-outline-marker)) {
	font: inherit !important;
	color: inherit !important;
	text-decoration: none !important;
	background-color: transparent !important;
	letter-spacing: normal !important;
	text-shadow: none !important;
}
.ribbon-group[data-label='Outline Tools'] {
	flex-wrap: nowrap;
	max-width: none;
}
.ribbon-group[data-label='Outline Tools'] .ribbon-row {
	flex: none;
}
.ribbon-group[data-label='Outline Tools'] :is(select, button.ribbon-inline) {
	height: 24px;
}
.dve-outline-filter {
	display: flex;
	align-items: center;
	gap: 0.5rem;
	padding-inline: 6px;
	white-space: nowrap;
}
`;function Ae(t){let o=re(t,be),{canvas:a,toolbar:s}=t,v=s&&pe(s,t.locale()),r=new Set,b=S,g=!0,m=!1,u,c=!1,p=de(e=>{let i=C(e,t.model()),n=E(i,b,r),h=Y.create(e,i.flatMap(l=>{let k=l.level<S,y=n[l.index],O={class:y?"dve-outline-block":"dve-outline-hidden"};k?(O.role="heading",O["aria-level"]=String(l.level)):l.node.type.name==="paragraph"&&(O["data-outline-body"]="");let T=[];if(l.node.type.name==="paragraph"&&(O.style=`--dve-outline-indent:${l.indent*1.1}rem`,y)){let K=l.end<=l.index+1?"bullet":r.has(l.id)?"plus":"minus";T.push(D.widget(l.pos+1,ue=>{let A=ue.dom.ownerDocument.createElement("span");return A.className="dve-outline-marker",A.dataset.marker=K,A.setAttribute("aria-hidden","true"),A},{side:-1,key:K,ignoreSelection:!0}))}return T.push(D.node(l.pos,l.pos+l.node.nodeSize,O)),T}));return{entries:i,visible:n,decorations:h,collapsed:r}}),d=e=>({editable:e.editable,model:t.model(),collaborating:t.collaborating?.()??!1,forcesTracking:t.forcesTracking?.()??!1,author:t.reviewAuthor?.()??"Author",revisionIds:t.revisionIds?.()});function f(e,i){let n=e.selection.$from.index(0);return M.getState(e)?.visible[n]?i[n]:void 0}function w(e){if(c||!e||e.isDestroyed)return;e!==u&&(u=e,e.updateState(e.state.reconfigure({plugins:[p,...e.state.plugins]})));let i=M.getState(e.state)?.entries??[],n=f(e.state,i),h=fe(e.state,d(e),i,n,r);v?.sync(b,g,m,h,t.locale())}function x(e){e.dispatch(e.state.tr.setMeta(M,!0))}function L(e,i){i&&j(e.state,e.dispatch,i.scrollIntoView()),ae(e)}return{sync:w,run(e){let i=u;if(!i||i.isDestroyed)return;let{state:n}=i,h=M.getState(n)?.entries??[],l=f(n,h);switch(e.key){case"level":if(!Number.isInteger(e.value)||e.value<1||e.value>S)return;b=e.value,r.clear(),x(i);break;case"expand":case"collapse":if(!l||l.end<=l.index+1)return;e.key==="expand"?r.delete(l.id):r.add(l.id),x(i);break;case"format":g=!g,a.toggleAttribute("data-outline-plain",!g);break;case"firstLine":m=!m,a.toggleAttribute("data-outline-first-line",m);break;case"up":case"down":{if(!l)return;let k=e.key==="up"?-1:1;L(i,ce(n,d(i),h,l,k));break}case"promote":case"paragraphLevel":case"demote":{let k=N(n,h),y=F(n,d(i),k,e.key==="paragraphLevel"?{level:e.value}:{direction:e.key==="promote"?-1:1});if(y){let O=C(y.doc,t.model());E(O,b,r)[y.selection.$from.index(0)]||(b=S,r.clear())}L(i,y);break}case"close":return}w(i)},dispose(){c=!0,u&&!u.isDestroyed&&u.updateState(u.state.reconfigure({plugins:u.state.plugins.filter(e=>e!==p)})),a.removeAttribute("data-outline-plain"),a.removeAttribute("data-outline-first-line"),v?.dispose(),o.remove()}}}export{Ae as mountView};
