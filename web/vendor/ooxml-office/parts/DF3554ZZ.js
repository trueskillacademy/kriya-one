import{a as wo,c as yo}from"./QMNIV6HU.js";import{a as Ri,b as Oi}from"./F6JY7OOO.js";import{a as fr,b as gr,c as xr,d as vr,e as wr,f as yr,g as Er,h as kr,i as Sr}from"./NKAFEPPL.js";import{a as ke,b as Ar}from"./KV4A6MF2.js";import{c as Vi,e as qi,f as Ki}from"./GTLSVTS5.js";import{$b as ca,$c as Sa,$d as Va,Aa as Br,Ab as Yr,Ae as ao,B as ur,Bb as Xr,Be as oo,C as hr,Cd as Da,Ce as no,Db as Zr,Dd as $a,De as so,Ed as _a,Ee as lo,Fd as te,Fe as po,Gd as j,Ge as co,Hb as Jr,Hd as za,He as _t,I as br,Id as Ba,Ie as uo,J as mr,Jb as Qr,Je as ho,Kb as ea,Ke as bo,Le as mo,Me as fo,Nb as ta,Ne as go,O as Or,Ob as ia,Oe as Ce,P as wt,Pb as Y,Pe as zt,Q as Nr,Qb as ra,Qd as Ha,Qe as xo,R as yt,Rd as oe,Re as vo,S as Ve,Sd as pe,T as Ae,Tb as aa,Td as Lt,Ub as oa,Ud as Fa,Va as Hr,Vb as na,Vc as wa,Vd as ja,Wa as qe,Wb as sa,Wc as ya,Wd as Ga,Xa as Fr,Xb as la,Xc as Ea,Xd as ce,Yb as da,Yd as It,Zb as pa,Zc as St,Zd as Mt,_b as z,_c as ka,_d as ie,a as Ge,ac as ua,ae as Ue,b as Zi,bc as ha,bd as Aa,be as qa,c as mt,cd as At,ce as Ka,d as Ji,dc as ba,de as ue,e as Qi,ec as ma,ed as Ca,ee as Ua,f as er,fc as fa,fd as Ta,fe as Rt,g as tr,gc as ga,gd as Ke,ge as Wa,h as ir,hc as xa,hd as Pa,he as Ot,i as rr,id as La,ie as Ya,j as ar,jb as jr,je as Xa,k as or,ke as Za,l as nr,le as Ja,m as sr,me as Qa,n as Q,ne as eo,o as ft,oe as V,p as lr,pd as Ct,pe as U,qd as Ia,qe as to,rc as va,rd as Ma,re as ne,sb as Gr,sd as Ra,se as io,t as dr,ta as Dr,tb as Vr,td as Tt,te as Nt,ua as $r,ub as Et,ud as Oa,ue as ro,v as pr,va as _r,vb as qr,vd as Na,ve as Dt,wb as Kr,we as $t,xb as Ur,xe as se,yb as kt,yd as Pt,ye as We,z as cr,za as zr,zb as Wr,ze as Ye}from"./O7E6HWWI.js";import{d as lt,e as ki,f as dt,h as Si,s as Ai,t as Ci}from"./RY4FKCMN.js";import{$a as Rr,Ga as gt,Ha as Cr,Ia as Tr,Ja as Pr,La as xt,Ma as Lr,Ra as Se,Sa as de,Ta as ae,Ya as Ir,Za as vt,_a as Mr,h as Bi}from"./2TIVTEKF.js";import{k as Di,t as $i}from"./P6TBFPOC.js";import{a as ct}from"./4KANOGZK.js";import{b as Yi}from"./25EWQEF2.js";import{a as bt}from"./4I4UP5DO.js";import{a as Wi}from"./QT434U6Q.js";import{g as _i}from"./N5SXPAUW.js";import{a as Fe}from"./BWPDMHWA.js";import{a as ht,b as He}from"./NIMIN7YD.js";import{a as Be,b as ut}from"./FP2QPGEV.js";import{a as ji}from"./FEBOIFYL.js";import{a as we,b as Mi}from"./PEQUOJUD.js";import{c as Ti,d as Pi,e as Li,f as Ii}from"./5XY4LGZG.js";import{c as Ee,e as Xi,f as je}from"./67WZVRRH.js";import{a as Gi}from"./WAYEBWCM.js";import{b as pt,d as Ni}from"./7EF7TCKR.js";import{a as Ui}from"./FZIJKEO4.js";import{a as ye,b as Hi,d as Fi}from"./CI53Y46J.js";import{h as Z,i as zi,l as J}from"./LQT7J3TJ.js";import{b as _e,c as hi,d as ze,e as H,f as bi,g as st,h as mi,i as fi}from"./2BM6P2OY.js";import{e as yi,z as Ei}from"./T22OKEJM.js";import{a as gi,b as xi,c as vi,d as ve}from"./TFXKBBJ2.js";import{b as wi}from"./AVJ6U3QZ.js";import{a as ei}from"./JEHN3IFY.js";import{b as F,f as X,h as Qt}from"./5C7XULRA.js";import{q as ui,s as $e}from"./GVJMFCU6.js";import{Fa as ci,_ as ai,ea as oi,fa as ot,ga as De,ha as nt,na as ni,oa as si,pa as li,qa as di,ra as pi}from"./6EDCXBX3.js";import{a as ii}from"./MIL35M2U.js";import{d as ri}from"./KAOJHUWC.js";import{Ea as ti,Fa as Ne}from"./HAMKV7R7.js";function Sn(e){e.get("pptx-ui-format-section")||H(e,"pptx-ui-format-section",class extends Ye(We(e,gr,"office-ui-format-section"),"pptx-ui-format-section"){})}function An(e){if(e.get("pptx-ui-slide-clipboard"))return;class i extends HTMLElement{copy;paste;text={copy:"Copy slides to system clipboard",paste:"Paste slides from system clipboard",copied:"Slides copied",pasted:"Slides pasted"};busy=!1;copyButton;pasteButton;status;constructor(){super();let t=this.attachShadow({mode:"open"});V(t,":host{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;color:var(--pptx-foreground,var(--foreground,#222))}button{padding:5px 8px;border:1px solid var(--pptx-border,var(--border,#ccc));border-radius:4px;background:var(--pptx-muted,var(--muted,#eee));color:inherit;font:inherit;font-size:12px;cursor:pointer}button:disabled{opacity:.5;cursor:default}[role=status]{max-width:400px;font-size:12px}"),this.copyButton=document.createElement("button"),this.copyButton.type="button",this.pasteButton=document.createElement("button"),this.pasteButton.type="button",this.status=document.createElement("span"),this.status.setAttribute("role","status"),this.status.setAttribute("aria-live","polite"),this.copyButton.addEventListener("click",()=>{this.run(this.copy,this.text.copied)}),this.pasteButton.addEventListener("click",()=>{this.run(this.paste,this.text.pasted)}),t.append(this.copyButton,this.pasteButton,this.status),this.sync()}get copyAction(){return this.copy}set copyAction(t){this.copy=t,this.sync()}get pasteAction(){return this.paste}set pasteAction(t){this.paste=t,this.sync()}get labels(){return this.text}set labels(t){this.text=t,this.sync()}sync(){this.copyButton.textContent=this.text.copy,this.pasteButton.textContent=this.text.paste,this.copyButton.disabled=this.busy||!this.copy,this.pasteButton.disabled=this.busy||!this.paste}async run(t,a){if(!(!t||this.busy)){this.busy=!0,this.status.textContent="",this.sync();try{await t(),this.status.textContent=a}catch(o){this.status.textContent=o instanceof Error?o.message:String(o)}finally{this.busy=!1,this.sync()}}}}H(e,"pptx-ui-slide-clipboard",i)}var Cn=`
.file { display: none; }
:host { container: pptx-ribbon-tabs / inline-size; }
.head {
	flex-wrap: nowrap;
	min-height: var(--office-ribbon-tab-height);
	border-bottom: 0;
	box-shadow: inset 0 calc(-1 * var(--office-border-width)) var(--office-border);
}
[role='tab'] { padding: 8px 14px; font-weight: 500; line-height: 18px; white-space: nowrap; }
[role='tab'][aria-selected='true']:not([data-contextual]) { color: var(--office-foreground); }
[role='tab'][data-tab='file'] { color: var(--office-accent); }
[role='tab'][data-tab='file'][aria-selected='true'] {
	background: var(--office-accent); color: var(--office-accent-foreground);
}
[role='tab'][data-tab='file'][aria-selected='true']::after { content: none; }
@container pptx-ribbon-tabs (max-width: 1000px) {
	[role='tab'] { padding-inline: 5px; }
}
@media (forced-colors: active) {
	[role='tab'][data-tab='file'][aria-selected='true'] {
		forced-color-adjust: none; background: Highlight; color: HighlightText;
		outline-color: HighlightText;
	}
}
`,et="[data-pptx-editor-chrome]",Xo="[data-pptx-viewport]",Zo="[data-smartart-node-id]",Eo="data-pptx-smartart-selected",Jo="pptx-smartart-selection-change",Je=new WeakMap;function Qo(e,i){let r=e.querySelector(Xo);for(let t of r?.querySelectorAll(`${Zo},[${Eo}]`)??[]){let a=t.getAttribute("data-smartart-node-id"),o=t.closest("[data-element-id]");t.toggleAttribute(Eo,!!(a&&i?.nodeIds.has(a)&&o?.getAttribute("data-element-id")===i.elementId))}}function Tn(e,i){let r=e.closest(et);r&&r.addEventListener("pointerdown",t=>{let a=t,o=a.target;if(a.button!==0||!(o instanceof Element)||o.closest(et)!==r||!o.closest(Xo)&&!o.closest('[data-pptx-chrome="slides"]'))return;let n=o.closest('[data-pptx-element="true"][data-element-id]'),s=(o.closest(Zo)??(n&&Zr(n,a.clientX,a.clientY)))?.getAttribute("data-smartart-node-id"),l=n?.getAttribute("data-element-id"),p=Je.get(r),c;if(l&&s){let b=p?.elementId===l&&(a.ctrlKey||a.metaKey||a.shiftKey),d=new Set(b?p.nodeIds:[]);d.has(s)?d.delete(s):d.add(s),c={elementId:l,nodeIds:d},b&&(a.preventDefault(),a.stopPropagation())}c?Je.set(r,c):Je.delete(r),Qo(r,c),r.dispatchEvent(new Event(Jo))},{capture:!0,signal:i})}function Pn(e,i,r){e.closest(et)?.addEventListener(Jo,i,{signal:r})}function Ln(e,i){let r=e.closest(et),t=r&&Je.get(r);return!r||t?.elementId!==i?[]:(Qo(r,t),[...t.nodeIds])}function In(e){let i=[...e.querySelectorAll("pptx-ui-ribbon-tabs")];return e instanceof HTMLElement&&e.localName==="pptx-ui-ribbon-tabs"&&i.unshift(e),i.flatMap(r=>[...r.shadowRoot?.querySelectorAll('[role="tab"]')??[]])}function Mn(e){if(e.get("pptx-ui-ribbon-tabs"))return;vr(e);let i=e.get("office-ui-ribbon");class r extends i{#e;#t;#i;#o=[];#r;#a;constructor(){super(),this.addEventListener("office-ribbon-select",this.#n),this.shadowRoot&&(this.shadowRoot.addEventListener("pointerdown",a=>{a.target instanceof HTMLElement&&a.target.closest('[data-tab="insert"], [data-tab="review"]')&&qe(a,this.ownerDocument)}),this.shadowRoot.addEventListener("dblclick",this.#d),V(this.shadowRoot,ne("pptx-ui-ribbon-tabs")+Cn))}connectedCallback(){this.hasAttribute("overflow-label")||this.setAttribute("overflow-label",""),super.connectedCallback(),this.#i=new AbortController,Tn(this,this.#i.signal),queueMicrotask(()=>{if(!this.isConnected||this.#t)return;let a=Ee(this);a&&(this.#t=Xi(a,o=>this.#e?.addInText?.(o)??o,"powerpoint",()=>this.#e?.manifestLocale??"en"))})}disconnectedCallback(){this.#i?.abort(),this.#t?.(),this.#t=void 0,super.disconnectedCallback()}get state(){return this.#e}set state(a){let o=a?.selected!==this.#e?.selected;o&&(this.#r=void 0),this.#e=a,this.label=a?.label??null,this.#l(),o&&this.#s()}#s(){this.ownerDocument.defaultView?.requestAnimationFrame(()=>{let a=this.renderRoot.querySelector('[role="tab"][aria-selected="true"]'),o=a?.parentElement;if(!a||!o||o.scrollWidth<=o.clientWidth)return;let n=a.offsetLeft-o.offsetLeft;n<o.scrollLeft?o.scrollLeft=n:n+a.offsetWidth>o.scrollLeft+o.clientWidth&&(o.scrollLeft=n+a.offsetWidth-o.clientWidth)})}setInstalledAddInTabs(a){if(this.#o=a,this.#a||!a.length)this.#l();else return import("./BBSETB35.js").then(({syncRibbonAddIns:o})=>{this.isConnected&&(this.#a=o,this.#l())})}#l(){let a=this.#e?.items??[];if(!this.#a){this.items=a,this.selected=this.#e?.selected??"";return}let o=new Set(a.map(({id:s})=>s)),n=this.#o.filter(({id:s})=>!o.has(s));this.#a(this,n),n.some(({id:s})=>s===this.#r)||(this.#r=void 0),this.items=[...a,...n],this.selected=this.#r??this.#e?.selected??"",this.toggleAttribute("data-manifest-tab-active",!!this.#r);for(let s of this.children)!(s instanceof HTMLElement)||!s.hasAttribute("data-add-in")||(s.hidden=s.dataset.ribbonTab!==this.#r)}tabButtons(){return[...this.renderRoot.querySelectorAll('[role="tab"]')]}#n=a=>{a.preventDefault();let o=a.detail.tab,n=this.#e?.items.find(s=>s.id===o)?.kind;if(!n&&this.#o.some(({id:s})=>s===o)){this.#r=o,this.#l();return}n&&(this.#r&&(this.#r=void 0,this.#l()),this.dispatchEvent(new CustomEvent("tab-select",{detail:{tab:o,kind:n},bubbles:!0,composed:!0})))};#d=a=>{let o=a.composedPath().find(n=>n instanceof HTMLElement&&n.getAttribute("role")==="tab");o&&o.dataset.tab!=="file"&&this.dispatchEvent(new CustomEvent("collapse-toggle",{bubbles:!0,composed:!0}))};updated(){super.updated();let a=new Map(this.#e?.items.map(o=>[o.id,o.kind]));for(let o of this.tabButtons()){let n=o.dataset.tab??"",s=a.get(n);o.toggleAttribute(Tt,s==="addIn"),o.toggleAttribute(Ct,s==="contextual"),s==="addIn"&&o.setAttribute(Tt,n),s==="contextual"&&o.setAttribute(Ct,n)}}}H(e,"pptx-ui-ribbon-tabs",r)}var Rn=`
pptx-ui-insert-chart-dialog, pptx-ui-insert-smartart-dialog, pptx-ui-pdf-export-dialog { display: contents; }
pptx-ui-search {
	border: 1px solid ${U("--pptx-field-border")};
	border-radius: ${U("--pptx-field-radius")};
	padding-inline: ${U("--pptx-space-3")};
}
pptx-ui-search[variant="titlebar"] {
	border-color: ${U("--pptx-field-border")};
	border-radius: 6px;
	padding-inline: 14px;
}
pptx-ui-search:focus-within { border-color: ${U("--pptx-field-border-focus")}; }
pptx-ui-checkbox {
	border: 1px solid ${U("--pptx-checkbox-border")};
	border-radius: ${U("--pptx-checkbox-radius")};
}
pptx-ui-checkbox:is([checked], [indeterminate]) { border-color: ${U("--pptx-checkbox-accent")}; }
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) :is(input[type="checkbox"], input[type="radio"]) {
	accent-color: ${U("--pptx-checkbox-accent")};
}
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) input[type="checkbox"] {
	width: ${U("--pptx-checkbox-size")};
	height: ${U("--pptx-checkbox-size")};
}
@media (pointer: coarse), (max-width: 767px) {
	:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) input[type="checkbox"] {
		width: ${U("--pptx-checkbox-size-touch")};
		height: ${U("--pptx-checkbox-size-touch")};
	}
}
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) :is(input[type="checkbox"], input[type="radio"], select):focus-visible {
	${to}
}
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) select {
	border-radius: ${U("--pptx-field-radius")};
	border-color: ${U("--pptx-field-border")};
}
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) input[type="range"][data-mixed]:not(:focus)::-webkit-slider-thumb { opacity: 0; }
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) input[type="range"][data-mixed]:not(:focus)::-moz-range-thumb { opacity: 0; }
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) input[type="range"][data-mixed]:not(:focus) { accent-color: GrayText; opacity: 0.6; }
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) input[type="color"][data-mixed]::-webkit-color-swatch {
	background-image: linear-gradient(to top right, Canvas 47%, GrayText 47% 53%, Canvas 53%);
}
:where([data-pptx-editor-chrome], [data-pptx-dialog], [role="dialog"]) input[type="color"][data-mixed]::-moz-color-swatch {
	background-image: linear-gradient(to top right, Canvas 47%, GrayText 47% 53%, Canvas 53%);
}
pptx-ui-context-menu { position: fixed; display: block; z-index: 9000; }
pptx-ui-context-menu[hidden] { display: none; }
@media (forced-colors: active) {
	pptx-ui-search, pptx-ui-checkbox { border-color: CanvasText; }
	pptx-ui-search:focus-within,
	pptx-ui-checkbox:focus-visible {
		outline: 2px solid Highlight;
		outline-offset: 2px;
	}
}
`,On=`
:host { display: block; flex: none; }
:host([hidden]) { display: none !important; }
[hidden] { display: none !important; }
nav {
	box-sizing: border-box; display: flex; align-items: stretch; justify-content: space-around; width: 100%;
	padding-bottom: max(env(safe-area-inset-bottom), 0px); border-top: 1px solid var(--pptx-border, #33334d);
	background: color-mix(in srgb, var(--pptx-secondary, #1e1e2e) 70%, transparent);
	color: var(--pptx-muted-foreground, #a5a5b5); font: 500 10px/1.2 var(--pptx-font,var(--office-font,system-ui,sans-serif));
}
button {
	position: relative; box-sizing: border-box; display: flex; flex: 1; flex-direction: column;
	align-items: center; justify-content: center; gap: 2px; min-width: 44px; min-height: 56px; padding: 6px 2px;
	border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; touch-action: manipulation;
	transition: transform .1s ease, color .1s ease;
}
@media (hover: hover) { button:hover:not(:disabled):not([aria-pressed="true"]) { color: var(--pptx-foreground, #e2e8f0); } }
button:active:not(:disabled) { transform: scale(.95); }
button:disabled { opacity: .4; pointer-events: none; }
button[aria-pressed="true"] { color: var(--pptx-primary, #6366f1); }
button:focus-visible { outline: 2px solid var(--pptx-ring, #6366f1); outline-offset: -2px; }
svg { flex: none; width: 20px; height: 20px; }
.badge {
	position: absolute; top: 4px; right: 25%; display: flex; align-items: center; justify-content: center;
	min-width: 16px; height: 16px; padding: 0 4px; box-sizing: border-box; border-radius: 9999px;
	background: var(--pptx-primary, #6366f1); color: #fff; font-size: 9px; font-weight: 600;
}
.pill { position: absolute; top: 0; left: 50%; width: 32px; height: 2px; border-radius: 9999px;
	background: var(--pptx-primary, #6366f1); transform: translateX(-50%); }
@media (forced-colors: active) {
	nav { border-top-color: CanvasText; background: Canvas; color: CanvasText; }
	button { color: ButtonText; } button[aria-pressed="true"] { color: Highlight; border-top: 2px solid Highlight; }
	.badge, .pill { forced-color-adjust: none; background: Highlight; color: HighlightText; }
	button:focus-visible { outline-color: Highlight; }
}
`,Nn=`
:host { display: block; flex: none; }
:host([hidden]) { display: none !important; }
[hidden], ::slotted([hidden]) { display: none !important; }
.bar {
	position: relative; z-index: 20; box-sizing: border-box; display: flex; align-items: center; gap: 4px;
	min-height: 52px; padding: max(env(safe-area-inset-top), 0px) 8px 4px; border-bottom: 1px solid var(--pptx-border, #33334d);
	background: color-mix(in srgb, var(--pptx-secondary, #1e1e2e) 50%, transparent);
	color: var(--pptx-card-foreground, #e2e8f0); font: 12px/1.2 var(--pptx-font,var(--office-font,system-ui,sans-serif));
}
.spacer { flex: 1; }
button {
	box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; flex: none;
	min-width: 44px; min-height: 44px; padding: 0; border: 0; border-radius: 6px; background: transparent;
	color: inherit; cursor: pointer; touch-action: manipulation; transition: transform .1s ease;
}
@media (hover: hover) { button:hover:not(:disabled) { background: var(--pptx-accent, #33334d); } }
button:active:not(:disabled) { transform: scale(.95); }
button:disabled { opacity: .4; cursor: default; }
button:focus-visible { outline: 2px solid var(--pptx-ring, #6366f1); outline-offset: -2px; }
button[aria-pressed="true"], button.present { color: var(--pptx-primary, #818cf8); }
button.share { padding: 0 12px; background: var(--pptx-primary, #6366f1); color: #fff; }
button.share:hover:not(:disabled) { background: color-mix(in srgb, var(--pptx-primary, #6366f1) 90%, transparent); }
svg { flex: none; width: 20px; height: 20px; }
@media (forced-colors: active) {
	.bar { border-bottom-color: CanvasText; background: Canvas; color: CanvasText; }
	button, button.share, button.present { color: ButtonText; background: ButtonFace; }
	button:hover:not(:disabled) { forced-color-adjust: none; background: Highlight; color: HighlightText; }
	button:focus-visible { outline-color: Highlight; }
}
`,Dn={ellipsis:[["circle",{cx:"12",cy:"12",r:"1"}],["circle",{cx:"19",cy:"12",r:"1"}],["circle",{cx:"5",cy:"12",r:"1"}]],menu:[["path",{d:"M4 5h16"}],["path",{d:"M4 12h16"}],["path",{d:"M4 19h16"}]],undo:[["path",{d:"M3 7v6h6"}],["path",{d:"M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"}]],redo:[["path",{d:"M21 7v6h-6"}],["path",{d:"M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"}]],sparkles:[["path",{d:"M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"}],["path",{d:"M20 2v4"}],["path",{d:"M22 4h-4"}],["circle",{cx:"4",cy:"20",r:"2"}]],download:[["path",{d:"M12 15V3"}],["path",{d:"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"}],["path",{d:"m7 10 5 5 5-5"}]],presentation:[["path",{d:"M2 3h20"}],["path",{d:"M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"}],["path",{d:"m7 21 5-5 5 5"}]],"share-2":[["circle",{cx:"18",cy:"5",r:"3"}],["circle",{cx:"6",cy:"12",r:"3"}],["circle",{cx:"18",cy:"19",r:"3"}],["line",{x1:"8.59",x2:"15.42",y1:"13.51",y2:"17.49"}],["line",{x1:"15.41",x2:"8.59",y1:"6.51",y2:"10.49"}]],layers:[["path",{d:"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"}],["path",{d:"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"}],["path",{d:"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"}]],plus:[["path",{d:"M5 12h14"}],["path",{d:"M12 5v14"}]],"settings-2":[["path",{d:"M14 17H5"}],["path",{d:"M19 7h-9"}],["circle",{cx:"17",cy:"17",r:"3"}],["circle",{cx:"7",cy:"7",r:"3"}]],"message-square":[["path",{d:"M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"}]],"sticky-note":[["path",{d:"M21 9a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z"}],["path",{d:"M15 3v5a1 1 0 0 0 1 1h5"}]],"chevron-left":[["path",{d:"m15 18-6-6 6-6"}]],"chevron-right":[["path",{d:"m9 18 6-6-6-6"}]],"chevron-down":[["path",{d:"m6 9 6 6 6-6"}]],timer:[["line",{x1:"10",x2:"14",y1:"2",y2:"2"}],["line",{x1:"12",x2:"15",y1:"14",y2:"11"}],["circle",{cx:"12",cy:"14",r:"8"}]],"mouse-pointer-2":[["path",{d:"M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"}]],"pen-tool":[["path",{d:"M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z"}],["path",{d:"m18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18"}],["path",{d:"m2.3 2.3 7.286 7.286"}],["circle",{cx:"11",cy:"11",r:"2"}]],highlighter:[["path",{d:"m9 11-6 6v3h9l3-3"}],["path",{d:"m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"}]],eraser:[["path",{d:"M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21"}],["path",{d:"m5.082 11.09 8.828 8.828"}]],"trash-2":[["path",{d:"M10 11v6"}],["path",{d:"M14 11v6"}],["path",{d:"M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"}],["path",{d:"M3 6h18"}],["path",{d:"M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"}]],"panel-right":[["rect",{width:"18",height:"18",x:"3",y:"3",rx:"2"}],["path",{d:"M15 3v18"}]],x:[["path",{d:"M18 6 6 18"}],["path",{d:"m6 6 12 12"}]],pause:[["rect",{x:"14",y:"3",width:"5",height:"18",rx:"1"}],["rect",{x:"5",y:"3",width:"5",height:"18",rx:"1"}]],play:[["path",{d:"M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"}]],"circle-pause":[["circle",{cx:"12",cy:"12",r:"10"}],["line",{x1:"10",x2:"10",y1:"15",y2:"9"}],["line",{x1:"14",x2:"14",y1:"15",y2:"9"}]],"circle-play":[["path",{d:"M9 9.003a1 1 0 0 1 1.517-.859l4.997 2.997a1 1 0 0 1 0 1.718l-4.997 2.997A1 1 0 0 1 9 14.996z"}],["circle",{cx:"12",cy:"12",r:"10"}]],"rotate-ccw":[["path",{d:"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"}],["path",{d:"M3 3v5h5"}]],"grid-2x2":[["path",{d:"M12 3v18"}],["path",{d:"M3 12h18"}],["rect",{x:"3",y:"3",width:"18",height:"18",rx:"2"}]],"zoom-in":[["circle",{cx:"11",cy:"11",r:"8"}],["line",{x1:"21",x2:"16.65",y1:"21",y2:"16.65"}],["line",{x1:"11",x2:"11",y1:"8",y2:"14"}],["line",{x1:"8",x2:"14",y1:"11",y2:"11"}]],"zoom-out":[["circle",{cx:"11",cy:"11",r:"8"}],["line",{x1:"21",x2:"16.65",y1:"21",y2:"16.65"}],["line",{x1:"8",x2:"14",y1:"11",y2:"11"}]],scan:[["path",{d:"M3 7V5a2 2 0 0 1 2-2h2"}],["path",{d:"M17 3h2a2 2 0 0 1 2 2v2"}],["path",{d:"M21 17v2a2 2 0 0 1-2 2h-2"}],["path",{d:"M7 21H5a2 2 0 0 1-2-2v-2"}]],captions:[["rect",{width:"18",height:"14",x:"3",y:"5",rx:"2",ry:"2"}],["path",{d:"M7 15h4M15 15h2M7 11h2M13 11h4"}]],monitor:[["rect",{width:"20",height:"14",x:"2",y:"3",rx:"2"}],["line",{x1:"8",x2:"16",y1:"21",y2:"21"}],["line",{x1:"12",x2:"12",y1:"17",y2:"21"}]],"monitor-off":[["path",{d:"M12 17v4"}],["path",{d:"M17 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 1.184-1.826"}],["path",{d:"m2 2 20 20"}],["path",{d:"M8 21h8"}],["path",{d:"M8.656 3H20a2 2 0 0 1 2 2v10a2 2 0 0 1-.293 1.042"}]],"arrow-left-right":[["path",{d:"M8 3 4 7l4 4"}],["path",{d:"M4 7h16"}],["path",{d:"m16 21 4-4-4-4"}],["path",{d:"M20 17H4"}]],"align-vertical-justify-center":[["rect",{width:"14",height:"6",x:"5",y:"16",rx:"2"}],["rect",{width:"10",height:"6",x:"7",y:"2",rx:"2"}],["path",{d:"M2 12h20"}]]},ko="http://www.w3.org/2000/svg";function fe(e,i){let r=e.createElementNS(ko,"svg");r.setAttribute("viewBox","0 0 24 24"),r.setAttribute("aria-hidden","true"),r.setAttribute("fill","none"),r.setAttribute("stroke","currentColor"),r.setAttribute("stroke-width","2"),r.setAttribute("stroke-linecap","round"),r.setAttribute("stroke-linejoin","round");for(let[t,a]of Dn[i]){let o=e.createElementNS(ko,t);for(let[n,s]of Object.entries(a))o.setAttribute(n,s);r.append(o)}return r}var $n={menu:"menu",undo:"undo",redo:"redo",ai:"sparkles",save:"download",present:"presentation",share:"share-2",slides:"layers",insert:"plus",inspector:"settings-2",comments:"message-square",notes:"sticky-note"};function en(e,i){return fe(e,$n[i])}var _n=e=>e,zn={slides:"pptx.sections.slides",insert:"pptx.mobileBar.insert",inspector:"pptx.field.format",comments:"pptx.toolbar.comments",notes:"pptx.notes.title"};function Bn(e){if(e.get("pptx-ui-mobile-bar"))return;class i extends HTMLElement{model={slideCount:0};nav=this.ownerDocument.createElement("nav");parts=va({slideCount:0}).map(t=>{let a=t.key,o=this.ownerDocument,n=o.createElement("button");n.type="button",n.dataset.mobileAction=a;let s=o.createElement("span"),l=o.createElement("span");l.className="badge",l.setAttribute("aria-hidden","true");let p=o.createElement("span");return p.className="pill",p.setAttribute("aria-hidden","true"),n.append(en(o,a),s,l,p),n.addEventListener("click",()=>this.dispatchEvent(new CustomEvent("mobile-bar-request",{detail:{id:a},bubbles:!0,composed:!0}))),{id:a,button:n,label:s,badge:l,pill:p}});constructor(){super();let t=this.attachShadow({mode:"open"});V(t,On),this.nav.setAttribute("part","bar"),this.nav.append(...this.parts.map(a=>a.button)),t.append(this.nav)}get state(){return this.model}set state(t){this.model=t,this.render()}connectedCallback(){this.render()}render(){let t=this.model,a=t.translate??_n;this.nav.setAttribute("aria-label",a("pptx.mobileBar.ariaLabel"));let o=t.slideCount===0;for(let{id:n,button:s,label:l,badge:p,pill:c}of this.parts){let b=t.activeSheet===n;s.hidden=t.hidden?.includes(n)===!0,s.disabled=o||t.disabled?.includes(n)===!0,s.setAttribute("aria-pressed",String(b)),n==="notes"&&s.setAttribute("aria-label",a("pptx.statusBar.toggleNotes")),l.textContent=a(zn[n]);let d=n==="comments"?t.commentCount??0:0;p.hidden=d<=0,p.textContent=d>99?"99+":String(d),c.hidden=!b}}}H(e,"pptx-ui-mobile-bar",i)}var tn=`
/* Table grid picker: 10 columns by 8 rows, the hovered block highlighted. */
.table-picker { padding:6px 10px 8px; }
.table-picker-label { min-height:18px; margin-bottom:4px; font-size:12px; }
.table-picker-grid { display:flex; flex-direction:column; gap:2px; width:max-content; outline-offset:2px; }
.table-picker-grid:focus-visible { outline:2px solid var(--pptx-ring,#6366f1); }
.table-picker-row { display:flex; gap:2px; }
.table-picker-cell { box-sizing:border-box; width:18px; height:18px; border:1px solid var(--pptx-border,#374151); border-radius:2px; }
.table-picker-cell[data-on] { background:var(--pptx-accent,#33334d); border-color:var(--pptx-primary,#6366f1); }
.table-picker-grid[aria-disabled] { opacity:.35; pointer-events:none; }
@media (pointer:coarse),(max-width:900px) {
	.table-picker-cell { width:26px; height:26px; }
}
`;function rn(e,i){let r=e.createElement("div");r.className="table-picker";let t=e.createElement("div");t.className="table-picker-label",t.setAttribute("aria-live","polite");let a=e.createElement("div");a.className="table-picker-grid",a.setAttribute("role","grid"),a.tabIndex=0,a.dataset.menuStop="";let o=[];for(let d=1;d<=8;d+=1){let u=e.createElement("div");u.setAttribute("role","row"),u.className="table-picker-row";for(let f=1;f<=10;f+=1){let h=e.createElement("div");h.setAttribute("role","gridcell"),h.className="table-picker-cell",h.dataset.row=String(d),h.dataset.column=String(f),o.push(h),u.append(h)}a.append(u)}r.append(t,a);let n=0,s=0,l=(d,u)=>`${d}x${u}`,p="",c=(d,u)=>{n=d,s=u;for(let f of o)f.toggleAttribute("data-on",Number(f.dataset.row)<=n&&Number(f.dataset.column)<=s);t.textContent=n>0?l(s,n):p};a.addEventListener("pointerover",d=>{let u=d.target.closest("[data-row]");u&&c(Number(u.dataset.row),Number(u.dataset.column))}),a.addEventListener("pointerleave",()=>c(0,0)),a.addEventListener("click",d=>{let u=d.target.closest("[data-row]");u&&!b.disabled&&i(Number(u.dataset.row),Number(u.dataset.column))}),a.addEventListener("focus",()=>c(n||1,s||1)),a.addEventListener("blur",()=>c(0,0)),a.addEventListener("keydown",d=>{let u={ArrowRight:[0,1],ArrowLeft:[0,-1],ArrowDown:[1,0],ArrowUp:[-1,0]}[d.key];u?(d.preventDefault(),d.stopPropagation(),c(Math.min(8,Math.max(1,(n||1)+u[0])),Math.min(10,Math.max(1,(s||1)+u[1])))):(d.key==="Enter"||d.key===" ")&&n>0&&!b.disabled&&(d.preventDefault(),d.stopPropagation(),i(n,s))});let b={el:r,disabled:!1,sync(d){p=d.heading,l=d.size,a.setAttribute("aria-label",d.heading),a.toggleAttribute("aria-disabled",b.disabled),c(n,s)},reset:()=>c(0,0)};return c(0,0),b}var Hn=`
:host { display: block; min-width: 0; color: var(--pptx-foreground, #e2e8f0); font: 13px/1.3 var(--pptx-font,var(--office-font,system-ui,sans-serif)); }
:host([hidden]), [hidden] { display: none !important; }
* { box-sizing: border-box; }
svg { flex: none; width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
button { font: inherit; color: inherit; touch-action: manipulation; cursor: pointer; }
button:disabled { opacity: .4; cursor: default; }
button:focus-visible { outline: 2px solid var(--pptx-ring, #6366f1); outline-offset: 2px; }
.grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.tile { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; min-height: 80px; padding: 10px 6px; border: 1px solid var(--pptx-border, #33334d); border-radius: 12px; background: var(--pptx-muted, #26263a); text-align: center; overflow-wrap: anywhere; }
.tile svg { color: var(--pptx-primary, #6366f1); }
.tile:active:not(:disabled) { background: var(--pptx-accent, #33334d); }
.tile .more { width: 10px; height: 10px; margin-top: -4px; opacity: .6; }
.head { display: flex; align-items: center; gap: 4px; margin-bottom: 8px; }
.back { display: inline-flex; align-items: center; gap: 2px; min-height: 44px; padding: 0 10px 0 4px; border: 0; border-radius: 8px; background: transparent; color: var(--pptx-primary, #6366f1); }
.back svg { width: 18px; height: 18px; }
.head strong { font-size: 14px; }
.shapes { display: grid; grid-template-columns: repeat(auto-fill, minmax(48px, 1fr)); gap: 6px; }
.shape { display: flex; align-items: center; justify-content: center; min-height: 48px; padding: 0; border: 1px solid var(--pptx-border, #33334d); border-radius: 8px; background: var(--pptx-muted, #26263a); }
.shape svg { width: 22px; height: 22px; }
.rows { display: flex; flex-direction: column; gap: 6px; }
.row { display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 6px 12px; border: 1px solid var(--pptx-border, #33334d); border-radius: 10px; background: var(--pptx-muted, #26263a); text-align: left; }
.row[aria-current="true"] { border-color: var(--pptx-primary, #6366f1); color: var(--pptx-primary, #6366f1); }
.row svg { width: 22px; height: 22px; color: var(--pptx-primary, #6366f1); }
${tn}
.table-picker { display: grid; justify-items: center; padding: 4px 0 8px; }
.table-picker-label { font-size: 13px; }
.table-picker-cell { width: min(30px, calc((100vw - 72px) / 10)); height: min(30px, calc((100vw - 72px) / 10)); }
@media (forced-colors: active) {
	.tile, .shape, .row { border-color: ButtonText; background: Canvas; }
	.tile svg, .row svg, .back { color: ButtonText; }
	.row[aria-current="true"] { forced-color-adjust: none; border-color: Highlight; background: Highlight; color: HighlightText; }
	.row[aria-current="true"] svg { forced-color-adjust: none; color: HighlightText; }
}
`,Fn=`.office-icon-picker .icon-filters {
	display: flex;
	align-items: center;
	gap: 8px;
	margin-bottom: 12px;
}
.office-icon-picker input[type='search'] {
	flex: 1;
	min-width: 0;
	padding: 6px 8px;
	color: var(--office-fg, #252525);
	background: var(--office-surface, #fff);
	border: 1px solid var(--office-border, #888);
	border-radius: 4px;
}
.office-icon-picker .icon-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(46px, 1fr));
	gap: 4px;
}
.office-icon-picker .icon-grid button {
	display: grid;
	place-items: center;
	min-height: 44px;
	background: #fff;
	border: 1px solid var(--office-border, #aaa);
	border-radius: 4px;
	cursor: pointer;
}
.office-icon-picker .icon-grid button[aria-pressed='true'] {
	outline: 2px solid var(--office-accent, #2266bb);
	outline-offset: -3px;
}
`,Bt="http://www.w3.org/2000/svg",jn=[["Arrow right","M4 12h16m-6-6 6 6-6 6"],["Bar chart","M4 4v16h16M8 16v-4m5 4V7m5 9v-6"],["Bell","M5 17h14l-2-3V9a5 5 0 0 0-10 0v5zM10 20h4"],["Calendar","M4 6h16v14H4zM4 10h16M8 4v4m8-4v4"],["Camera","M3 7h5l2-3h4l2 3h5v13H3zM9 13a3 3 0 1 0 6 0 3 3 0 0 0-6 0z"],["Check mark","m4 12 5 5L20 6"],["Clock","M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0zm9-5v5l3 2"],["Cloud","M7 18a4 4 0 1 1 0-8 5 5 0 0 1 9.7 1 3.5 3.5 0 1 1 .8 7z"],["Document","M6 3h8l4 4v14H6zm8 0v5h4M9 12h6m-6 4h6"],["Envelope","M3 6h18v12H3zm0 0 9 7 9-7"],["Flag","M5 21V4c4-3 7 3 14 0v10c-7 3-10-3-14 0"],["Heart","M12 20 5 13c-6-6 2-12 7-6 5-6 13 0 7 6z"],["Home","m3 11 9-8 9 8M6 9v12h12V9m-8 12v-6h4v6"],["Light bulb","M9 17v-3a6 6 0 1 1 6 0v3zm0 3h6"],["Location pin","M12 21s-7-6-7-12a7 7 0 0 1 14 0c0 6-7 12-7 12zm0-9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],["Lock","M5 10h14v11H5zm3 0V7a4 4 0 1 1 8 0v3m-4 5v2"],["Person","M8 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0zM4 21v-2a8 6 0 0 1 16 0v2z"],["Shield","m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6z"],["Star","m12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"]];function Gn(e,i={}){let r=e.ownerDocument,t=r.defaultView?.customElements;Gi(t),ji(t);let a=r.createElement("office-ui-dialog");a.heading=i.heading??"Icons",a.closeLabel=i.close??null,a.style.setProperty("--office-dialog-width","min(420px, calc(100vw - 32px))");let o=r.createElement("style");o.textContent=Fn;let n=r.createElement("div");n.className="office-icon-picker";let s=r.createElement("div");s.className="icon-filters";let l=r.createElement("input");l.type="search",l.placeholder=i.search??"Search icons",l.setAttribute("aria-label",l.placeholder);let p=r.createElement("input");p.type="color",p.value="#262626",p.setAttribute("aria-label",i.color??"Icon color");let c=r.createElement("div");c.className="icon-grid";let b=r.createElement("p");b.textContent=i.empty??"No matching icons.",b.setAttribute("role","status");let d=r.createElement("office-ui-dialog-footer");d.slot="footer",s.append(l,p),n.append(s,c,b),a.append(o,n,d);let u=new Set,f=T=>i.iconName?.(T)??T,h=(T,w,k)=>{let I=r.createElementNS(Bt,"svg");I.setAttribute("xmlns",Bt),I.setAttribute("width",String(k)),I.setAttribute("height",String(k)),I.setAttribute("viewBox","0 0 24 24");let $=r.createElementNS(Bt,"path");return $.setAttribute("d",T),$.setAttribute("stroke",w),$.setAttribute("fill","none"),$.setAttribute("stroke-width","1.75"),$.setAttribute("stroke-linecap","round"),$.setAttribute("stroke-linejoin","round"),I.append($),I},m=()=>{d.state={actions:[{id:"cancel",label:i.cancel??"Cancel"},{id:"insert",label:i.insert??"Insert",variant:"primary",disabled:u.size===0}]}},x=()=>{let T=l.value.trim().toLocaleLowerCase(),w=jn.filter(([k])=>[k,f(k)].some(I=>I.toLocaleLowerCase().includes(T)));c.replaceChildren(...w.map(k=>{let[I,$]=k,E=r.createElement("button");return E.type="button",E.title=f(I),E.setAttribute("aria-label",E.title),E.setAttribute("aria-pressed",String(u.has(k))),E.append(h($,p.value,26)),E.addEventListener("click",()=>{u.delete(k)||u.add(k),E.setAttribute("aria-pressed",String(u.has(k))),m()}),E})),b.hidden=w.length>0,m()};return l.addEventListener("input",x),p.addEventListener("input",x),x(),new Promise(T=>{a.addEventListener("office-dialog-close",()=>{queueMicrotask(()=>a.remove()),T([])}),d.addEventListener("office-dialog-footer-request",w=>{let{id:k}=w.detail;k==="insert"&&T([...u].map(([I,$])=>({name:f(I),path:$,color:p.value,svg:h($,p.value,96).outerHTML}))),a.close()}),e.append(a),a.show()})}async function Vn(e,i,r,t){let a=await Vi(e,r?{heading:t("pptx.insert.screenClipping","Screen Clipping"),close:t("pptx.common.close","Close"),cancel:t("pptx.common.cancel","Cancel"),insert:t("pptx.common.insert","Insert"),x:t("pptx.inspector.x","X"),y:t("pptx.inspector.y","Y"),width:t("pptx.inspector.w","Width"),height:t("pptx.inspector.h","Height")}:void 0);if(!a)return;let o=Math.min(1,i.width/a.width,i.height/a.height),n=a.width*o,s=a.height*o,l=t("pptx.insert.screenshot","Screenshot");return{...ci(a.toDataURL("image/png"),{x:(i.width-n)/2,y:(i.height-s)/2,width:n,height:s,altText:l}),name:l}}var qn='<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 192 192"><rect width="192" height="192" fill="#28394c"/><circle cx="96" cy="72" r="28" fill="#9eafc3"/><path d="M40 166v-10a56 56 0 0 1 112 0v10Z" fill="#9eafc3"/></svg>';async function Kn(e,{width:i,height:r},t){let a=Math.min(i,r)*.3,o=await At(e,qn,192,192);return{type:"image",id:Fe(),name:t,altText:t,x:i-a-i*.05,y:r-a-r*.05,width:a,height:a,shapeType:"ellipse",cropShape:"ellipse",imageData:o.toDataURL("image/png"),liveFeed:!0}}var Un=`.pptx-wordart-insert input[type='text'] {
	width: 100%;
	box-sizing: border-box;
	padding: 6px 8px;
}
.pptx-wordart-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(54px, 1fr));
	gap: 4px;
	margin-top: 12px;
}
.pptx-wordart-grid button {
	display: grid;
	place-items: center;
	min-height: 52px;
	cursor: pointer;
	border: 1px solid var(--office-border, #aaa);
	border-radius: 4px;
	background: #fff;
}
.pptx-wordart-grid button[aria-pressed='true'] {
	outline: 2px solid var(--office-accent, #2266bb);
	outline-offset: -3px;
}
.pptx-graphic-error {
	position: fixed;
	bottom: 16px;
	left: 50%;
	transform: translateX(-50%);
	z-index: 1202;
	padding: 10px 16px;
	border-radius: 4px;
	background: var(--office-surface, #fff);
	color: var(--office-fg, #252525);
	border: 1px solid var(--office-border, #888);
}
`;function an(e,i,r){let t=!1;return a=>{if(t)return;let o=i(),n=o.getGraphicTarget?.(),s=n?.slides[n.slideIndex];if(!o.editable||!n||!s)return;t=!0;let l=a.kind==="graphic"&&a.value==="symbol"?Fr(e.ownerDocument):void 0,p=(b,d,u)=>oe(o,[b,d],u),c=()=>{let b=i(),d=b.getGraphicTarget?.(),u=d?.slides[d.slideIndex],f=u===s||a.value==="recordAudio"&&u?.id===s.id;return e.isConnected&&b.editable&&f?d:void 0};(a.kind==="workflow"?Wn(e,n,a.value,p,c,r):a.kind==="zoom"?be(e,p("pptx.insert.zoom","Zoom"),p).then(b=>b?.pickRibbonZoom(e,n,a.value,p,c,r)):l?on(e,p("pptx.insert.symbol","Symbol"),p).then(b=>{let d=c()?b:void 0;l(d)&&r?.()}):a.value==="icons"?Xn(e,n,p):Yn(e,n,a.value,p)).then(b=>{if(!b)return;let d=c(),u=Array.isArray(b)?b:[b];if(!(!d||!u.length||!pe(i(),a))){for(let f of u)d.insert(f);r?.()}}).catch(()=>{if(l?.(),!e.isConnected)return;let b=e.ownerDocument.createElement("div");b.setAttribute("role","alert"),b.className="pptx-graphic-error",b.textContent=p("pptx.graphic.insertFailed","Could not insert the selected item."),e.append(b),setTimeout(()=>b.remove(),5e3)}).finally(()=>{t=!1})}}var be=(e,i,r)=>ae(de,{host:e,title:i,translate:t=>r(t,t)});async function Wn(e,i,r,t,a,o){switch(r){case"model3d":case"object":{let n=r==="model3d"?t("pptx.insert.models3d","3D Models"):t("pptx.insert.object","Object");return(await be(e,n,t))?.pickLocalObject(e,i.canvasSize,r,t)}case"screenshot":case"screenClipping":return Vn(e,i.canvasSize,r==="screenClipping",t);case"screenRecording":return be(e,t("pptx.insert.screenRecording","Screen Recording"),t).then(n=>n?.pickScreenRecording(e,i.canvasSize,t));case"recordAudio":return(await be(e,t("pptx.insert.audio","Audio"),t))?.recordAudioClip(e,i.canvasSize,()=>a()!==void 0,(n,s)=>t(n,n,s));case"photoAlbum":{let n=await be(e,t("pptx.insert.photoAlbum","Photo Album"),t),s=await n?.pickPhotoAlbum(e,t);if(!n||!s||!a())return;await n.downloadPhotoAlbum(s),o?.();return}case"reuseSlides":{let n=await(await be(e,t("pptx.insert.reuseSlides","Reuse Slides"),t))?.pickReuseSlides(e,t),s=a();if(!n||!s?.importSlides)return;await s.importSlides(n.source,n.indexes,n.options),o?.();return}}}function Vt(e,i,r,t){let{width:a,height:o}=e.canvasSize;return{type:"text",id:Fe(),name:i,text:r,x:a/4,y:o/3,width:a/2,height:o/3,textStyle:{fontSize:t,color:"#000000",align:"center"}}}async function Yn(e,i,r,t){if(r==="symbol"){let a=t("pptx.insert.symbol","Symbol"),o=await on(e,a,t);return o?Vt(i,a,o,24):void 0}if(r==="wordArt")return Zn(e,i,t);if(r==="cameo")return Kn(e.ownerDocument,i.canvasSize,t("pptx.insert.cameo","Cameo"));if(r==="forms"){let a=await Qa(e,n=>t(`pptx.forms.${n}`,n));if(!a)return;let o=Vt(i,a.title,a.title,26);return o.height=48,o.textStyle={...o.textStyle,color:"#0563c1",underline:!0},o.actionClick={url:a.url,tooltip:a.title},o}}async function Xn(e,i,r){let t=await Gn(e,{heading:r("pptx.insert.icons","Icons"),search:r("pptx.graphic.searchIcons","Search icons"),color:r("pptx.graphic.iconColor","Icon color"),empty:r("pptx.graphic.noIcons","No matching icons."),cancel:r("pptx.common.cancel","Cancel"),insert:r("pptx.common.insert","Insert"),close:r("pptx.common.close","Close")}),{width:a,height:o}=i.canvasSize,n=Math.max(1,Math.ceil(Math.sqrt(t.length))),s=Math.max(1,Math.ceil(t.length/n)),l=Math.min(a/(n+1),o/(s+1),o/4),p=l*.8;return Promise.all(t.map(async(c,b)=>{let d=await At(e.ownerDocument,c.svg,192,192);return{type:"image",id:Fe(),name:c.name,altText:c.name,x:(a-n*l)/2+(b%n+.1)*l,y:(o-s*l)/2+(Math.floor(b/n)+.1)*l,width:p,height:p,imageData:d.toDataURL("image/png"),svgData:`data:image/svg+xml;base64,${btoa(c.svg)}`}}))}function on(e,i,r){return Sr(e,{heading:i,close:r("pptx.common.close","Close"),font:r("pptx.ribbon.font","Font")})}function Zn(e,i,r){let t=e.ownerDocument,a=r("pptx.insert.wordArt","WordArt"),o=t.createElement("div");o.className="pptx-wordart-insert";let n=t.createElement("style");n.textContent=Un;let s=t.createElement("input");s.type="text",s.setAttribute("aria-label",r("pptx.graphic.wordArtText","WordArt text")),s.value=r("pptx.graphic.wordArtPlaceholder","Your text here"),s.addEventListener("focus",()=>s.select(),{once:!0});let l=t.createElement("div");return l.className="pptx-wordart-grid",o.append(n,s,l),new Promise(p=>{let c,b=He(e,o,()=>{if(!c||!s.value.trim())return;let u=Vt(i,a,s.value,40);u.textStyle={...u.textStyle,...vt(c,i.themeColors),...Mr(c)},p(u),b.dialog.close()},()=>{p(void 0),b.dialog.remove()}),d=()=>b.sync(a,r("pptx.common.close","Close"),r("pptx.common.cancel","Cancel"),r("pptx.common.insert","Insert"),!!c&&!!s.value.trim());for(let[u,f]of Rr.entries()){let h=t.createElement("button");h.type="button",h.title=r(`pptx.gallery.wordArtStyles.style${u}`,f.label),h.setAttribute("aria-label",h.title),h.setAttribute("aria-pressed","false"),h.innerHTML=Ir(`insert-wordart-${u}`,vt(f,i.themeColors),{width:44,height:44}),h.addEventListener("click",()=>{l.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed","false"),h.setAttribute("aria-pressed","true"),c=f,d()}),l.append(h)}s.addEventListener("input",d),d(),b.dialog.show()})}var So="http://www.w3.org/2000/svg";function Le(e,i,r="0 0 20 20"){let t=e.createElementNS(So,"svg");t.setAttribute("viewBox",r),t.setAttribute("aria-hidden","true");let a=e.createElementNS(So,"path");return a.setAttribute("d",i),t.append(a),t}function ge(e,i){return Le(e,se[i]??"")}function Te(e,i,r,t,a={}){let o=e.createElement("div");o.className=a.split?"menu split":"menu",o.dataset.ribbonControl=i;let n=e.createElement("button");n.type="button",n.className=a.large&&!a.split?"trigger large":"trigger",n.dataset.pptxCompact="",n.setAttribute("aria-haspopup","menu"),n.setAttribute("aria-expanded","false");let s=e.createElement("span");s.className="label";let l=e.createElement("button");a.split?(l.type="button",l.className="primary",l.dataset.pptxCompact="",l.append(ge(e,r),s),l.addEventListener("click",a.split.primary),n.classList.add("caret"),n.append(ge(e,"chevronDown"))):n.append(ge(e,r),s,ge(e,"chevronDown"));let p=e.createElement("div");p.className=a.grid?"list grid":"list",p.setAttribute("role","menu"),p.hidden=!0,o.append(...a.split?[l,n,p]:[n,p]);let c=()=>[...p.querySelectorAll("button:not(:disabled), [data-menu-stop]:not([aria-disabled])")],b=()=>{p.hidden=!0,n.setAttribute("aria-expanded","false")},d=()=>{p.hidden||ke(p,o.getBoundingClientRect())},u=h=>{n.disabled||(p.hidden=!1,n.setAttribute("aria-expanded","true"),d(),h&&c()[0]?.focus())};n.addEventListener("click",()=>p.hidden?u(!1):b()),o.addEventListener("keydown",h=>{let m=c(),x=m.indexOf(e.activeElement);if(h.key==="ArrowDown"||h.key==="ArrowUp"){if(h.preventDefault(),h.stopPropagation(),p.hidden)u(!0);else if(m.length){let T=h.key==="ArrowDown"?1:-1;m[(x+T+m.length)%m.length].focus()}}else h.key==="Tab"?b():(h.key===" "||h.key==="Enter")&&h.stopPropagation()});let f=h=>{let m=e.createElement("button");if(m.type="button",m.setAttribute("role","menuitem"),m.dataset.pptxCompact="",m.dataset.insertItem=h.id,h.disabled&&(m.disabled=!0),h.current&&m.setAttribute("aria-current","true"),h.glyph){let x=Le(e,h.glyph,h.viewBox??"0 0 24 24");h.transform&&h.transform!=="none"&&(x.style.transform=h.transform),m.append(x)}return a.grid?(m.title=h.title??h.label,m.setAttribute("aria-label",h.label)):(m.title=h.title??"",m.append(e.createTextNode(h.label))),m.addEventListener("click",()=>{b(),n.focus(),t(h.id)}),m};return{el:o,trigger:n,close:b,place:d,isOpen:()=>!p.hidden,sync(h){s.textContent=h.label,a.split?(l.title=h.title,l.disabled=h.primaryDisabled??h.disabled,l.setAttribute("aria-label",h.label),n.title=h.menuTitle??h.menuLabel,n.setAttribute("aria-label",h.menuLabel)):(n.title=h.title,n.setAttribute("aria-label",h.label)),n.disabled=h.disabled,p.setAttribute("aria-label",h.menuLabel),h.disabled&&b();let m=h.items.map(x=>[x.id,x.label,x.disabled,x.title,x.section,x.current]).join("|");if(p.dataset.key!==m){p.dataset.key=m;let x=[],T;for(let w of h.items){if(w.section&&w.section!==T){let k=e.createElement("div");k.className="heading",k.setAttribute("role","presentation"),k.textContent=w.section,x.push(k)}T=w.section,x.push(f(w))}p.replaceChildren(...a.header?[a.header]:[],...x)}}}}var Jn=["insert.text.textBox","insert.illustrations.shapes","insert.images.pictures","insert.images.screenshot","insert.images.photoAlbum","insert.tables.table","insert.illustrations.chart","insert.illustrations.smartArt","insert.symbols.equation","insert.symbols.symbol","insert.text.wordArt","insert.illustrations.icons","insert.illustrations.threeDModels","insert.text.object","insert.media.media","insert.media.screenRecording","insert.slides.newSlide","insert.slides.reuseSlides","insert.links.zoom","insert.links.link","insert.text.dateTime","insert.comments.comment","insert.camera.cameo","insert.forms.forms","insert.addIns.getAddIns","insert.addIns.myAddIns"],Ao="insert.links.zoom",Co="insert.images.screenshot",he=new Map(Ue.flatMap(e=>e.items.flat()).map(e=>[e.control,e])),Qn="M12 4 6 10l6 6",es="m5 8 5 5 5-5";function ts(e){if(e.get("pptx-ui-mobile-insert"))return;class i extends HTMLElement{model={editable:!1,hasSelection:!1,shapeType:"rect",chartKind:"column"};insertGraphic=an(this,()=>this.model,()=>{this.dispatchEvent(new Event("mobile-insert-complete",{bubbles:!0,composed:!0}))});view="home";body=this.ownerDocument.createElement("div");constructor(){super();let t=this.attachShadow({mode:"open"});V(t,Hn),t.append(this.body,this.ownerDocument.createElement("slot"))}get state(){return this.model}set state(t){this.model=t,this.render()}connectedCallback(){this.render()}disconnectedCallback(){queueMicrotask(()=>{this.isConnected||this.closePicker()})}reset(){this.closePicker(),this.view="home",this.render()}closePicker(){this.querySelector("office-ui-dialog[open]")?.close()}text(t){return oe(this.model,t)}request(t){if(pe(this.model,t)){if(t.kind==="addIns"){let a=Ee(this);if(!a)return;je(a,t.value,o=>this.text([`pptx.addIns.${o}`,o]),"powerpoint",this.text(["pptx.addIns.manifestLocale","en"]));return}if(t.kind==="graphic"||t.kind==="zoom"||t.kind==="workflow"){this.insertGraphic(t);return}this.dispatchEvent(new CustomEvent("insert-request",{detail:t,bubbles:!0,composed:!0}))}}open(t){this.view=t,this.render()}button(t,a,...o){let n=this.ownerDocument.createElement("button");return n.type="button",n.className=t,n.setAttribute("aria-label",a),n.append(...o),n}tile(t){let a=ue(this.model,t);if(a.hidden)return null;let o=this.ownerDocument,n=this.text(t.label),s=t.control===Co?"screenshot":t.special==="shapes"?"shapes":t.special==="chart"?"chart":t.control===Ao?"zoom":t.picker==="table"?"table":t.special==="layouts"&&((this.model.layouts??[]).length>0||this.model.slideTemplatesAvailable===!0)?"layouts":null,l=o.createElement("span");l.textContent=n;let p=this.button("tile",n,ge(o,t.icon),l);if(s){let b=Le(o,es,"0 0 20 20");b.classList.add("more"),p.append(b)}p.dataset.insertControl=t.control;let c=t.intent??t.menu?.find(b=>b.intent)?.intent;return p.disabled=s?a.disabled:a.disabled||!c,p.title=this.text(t.tip),p.addEventListener("click",()=>{s?this.open(s):c&&this.request(c)}),p}head(t){let a=this.ownerDocument,o=a.createElement("div");o.className="head";let n=this.button("back",this.text(["pptx.ribbon.tab.insert","Insert"]),Le(a,Qn,"0 0 20 20"),a.createTextNode(this.text(["pptx.ribbon.tab.insert","Insert"])));n.addEventListener("click",()=>this.open("home"));let s=a.createElement("strong");return s.textContent=this.text(t.label),o.append(n,s),o}render(){let t=this.ownerDocument,a=[];if(this.view==="home"){let o=t.createElement("div");o.className="grid";for(let n of Jn){let s=this.tile(he.get(n));s&&o.append(s)}a.push(o)}else if(this.view==="shapes"){a.push(this.head(he.get("insert.illustrations.shapes")));let o=t.createElement("div");o.className="shapes";for(let n of wa){let s=this.text([n.i18nKey,n.label]),l=Le(t,Dt[n.glyph]??"","0 0 16 16"),p=$t(n.glyphClass);p!=="none"&&(l.style.transform=p);let c=this.button("shape",s,l);c.title=s,c.disabled=!this.model.editable,c.addEventListener("click",()=>this.request({kind:"shape",value:n.type})),o.append(c)}a.push(o)}else if(this.view==="chart"){a.push(this.head(he.get("insert.illustrations.chart")));let o=t.createElement("div");o.className="rows";for(let n of bt){let s=this.text([n.labelKey,n.label]),l=this.button("row",s,ge(t,"chart"),t.createTextNode(s));l.addEventListener("click",()=>this.request({kind:"chart",value:n.id})),o.append(l)}if(this.model.chartDialogAvailable){let n=this.text(["pptx.ribbon.insertChartDialog","Insert Chart..."]),s=this.button("row",n,t.createTextNode(n));s.dataset.insertControl="insert.illustrations.chartDialog",s.addEventListener("click",()=>this.request({kind:"chartDialog"})),o.append(s)}a.push(o)}else if(this.view==="zoom"||this.view==="screenshot"){let o=he.get(this.view==="zoom"?Ao:Co);if(o){a.push(this.head(o));let n=t.createElement("div");n.className="rows";for(let s of o.menu??[]){let{intent:l}=s;if(!l)continue;let p=this.text(s.label),c=this.button("row",p,t.createTextNode(p));c.disabled=!pe(this.model,l),c.addEventListener("click",()=>this.request(l)),n.append(c)}a.push(n)}}else if(this.view==="layouts"){a.push(this.head(he.get("insert.slides.newSlide")));let o=t.createElement("div");o.className="rows";for(let n of this.model.layouts??[]){let s=this.button("row",n.name,t.createTextNode(n.name));s.toggleAttribute("aria-current",n.path===this.model.currentLayoutPath),s.addEventListener("click",()=>this.request({kind:"newSlide",value:n.path})),o.append(s)}if(this.model.slideTemplatesAvailable){let n=this.text(["pptx.home.slideTemplatesMenu","Slide Templates..."]),s=this.button("row",n,t.createTextNode(n));s.dataset.insertControl="insert.slides.slideTemplates",s.addEventListener("click",()=>this.request({kind:"slideTemplates"})),o.append(s)}a.push(o)}else{a.push(this.head(he.get("insert.tables.table")));let o=rn(t,(n,s)=>this.request({kind:"table",rows:n,columns:s}));o.disabled=!this.model.editable,o.sync({heading:this.text(["pptx.insert.tablePicker","Insert Table"]),size:(n,s)=>this.text(["pptx.insert.tableSize","{{columns}}x{{rows}} Table"]).replace("{{columns}}",String(n)).replace("{{rows}}",String(s))}),a.push(o.el)}this.body.replaceChildren(...a)}}H(e,"pptx-ui-mobile-insert",i)}var is=e=>e,To=[{id:"menu",icon:"menu",labelKey:"pptx.mobileToolbar.menu",className:""},{id:"undo",icon:"undo",labelKey:"pptx.toolbar.undo",className:""},{id:"redo",icon:"redo",labelKey:"pptx.toolbar.redo",className:""},{id:"ai",icon:"ai",labelKey:"pptx.toolbar.toggleAiAssistant",className:""},{id:"save",icon:"save",labelKey:"pptx.toolbar.save",className:""},{id:"present",icon:"present",labelKey:"pptx.toolbar.present",className:"present"},{id:"share",icon:"share",labelKey:"pptx.toolbar.share",className:"share"}],rs=["menu","undo","redo","ai","share"];function as(e){if(e.get("pptx-ui-mobile-toolbar"))return;class i extends HTMLElement{model={editable:!1,canUndo:!1,canRedo:!1};bar=this.ownerDocument.createElement("div");aiSlot=this.ownerDocument.createElement("slot");collaborationSlot=this.ownerDocument.createElement("slot");buttons=new Map(To.map(({id:t,icon:a,className:o})=>{let n=this.ownerDocument.createElement("button");return n.type="button",n.className=o,n.dataset.mobileToolbar=t,n.append(en(this.ownerDocument,a)),n.addEventListener("click",()=>this.dispatchEvent(new CustomEvent("mobile-toolbar-request",{detail:{id:t},bubbles:!0,composed:!0}))),[t,n]}));constructor(){super();let t=this.attachShadow({mode:"open"});V(t,Nn);let a=this.ownerDocument.createElement("span");a.className="spacer",this.aiSlot.name="ai",this.collaborationSlot.name="collaboration";let o=n=>this.buttons.get(n);this.bar.className="bar",this.bar.setAttribute("role","toolbar"),this.bar.setAttribute("part","bar"),this.bar.append(o("menu"),o("undo"),o("redo"),a,o("ai"),this.aiSlot,o("save"),o("present"),o("share"),this.collaborationSlot),t.append(this.bar)}get state(){return this.model}set state(t){this.model=t,this.render()}connectedCallback(){this.render()}render(){let t=this.model,a=t.translate??is;this.bar.setAttribute("aria-label",a("pptx.mobileToolbar.toolbar"));for(let{id:n,labelKey:s}of To){let l=this.buttons.get(n),p=a(s);l.title=p,l.setAttribute("aria-label",p),l.hidden=t.hidden?.includes(n)===!0||rs.includes(n)&&!t.editable||n==="ai"&&t.aiVisible!==!0,l.disabled=t.disabled?.includes(n)===!0||n==="undo"&&!t.canUndo||n==="redo"&&!t.canRedo}this.buttons.get("ai").setAttribute("aria-pressed",String(t.aiActive===!0));let o=this.buttons.get("menu");t.menuOpen===void 0?o.removeAttribute("aria-expanded"):o.setAttribute("aria-expanded",String(t.menuOpen)),this.aiSlot.hidden=this.collaborationSlot.hidden=!t.editable}}H(e,"pptx-ui-mobile-toolbar",i)}var os=`/* The surface alone; the rest of the styles come with the body (notes-page-body.css). */
:host {
	position: fixed;
	inset: 0;
	z-index: 1300;
	display: flex;
	flex-direction: column;
	background: var(--office-surface);
	color: var(--office-foreground);
}
`,ns=class extends J{static styles=Z(os);static properties={state:{attribute:!1}};#e;#t;#i;constructor(){super(),this.addEventListener("keydown",this.#s)}connectedCallback(){let e=Se();e&&(this.#e??=new e.NotesPageBody(this)),super.connectedCallback(),this.ownerDocument.addEventListener("keydown",this.#l,!0),this.#i=ha(this.ownerDocument,()=>{this.#e?.cancel()||this.#a()}),this.#e?this.#o():this.#r()}disconnectedCallback(){this.#t?.abort(),this.#e?.disconnected(),this.ownerDocument.removeEventListener("keydown",this.#l,!0),this.#i?.(),super.disconnectedCallback()}commitNotes(){this.#e?.commitAll()}render(){return this.#e?.render()??X}updated(){this.#e?.updated()}#o(){this.ensureRendered(),this.#e?.connected()}async#r(){let{signal:e}=this.#t=new AbortController,i="pptx.view.notesPage",r=this.state?.translate?.(i),t=await ae(de,{host:this,title:r&&r!==i?r:"Notes Page",translate:a=>this.state?.translate?.(a),signal:e});if(!e.aborted){if(!t){this.#a();return}this.#e??=new t.NotesPageBody(this),this.requestUpdate(),this.#o()}}#a=()=>{this.#e?this.#e.close():mi(this,"notes-page-close",void 0)};#s=e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="s"){this.commitNotes();return}let i=e.composedPath()[0]?.closest?.('textarea, [contenteditable="true"]');if((e.ctrlKey||e.metaKey)&&/^[zy]$/iu.test(e.key)&&!i){this.commitNotes();return}e.stopPropagation(),(e.key==="PageUp"||e.key==="PageDown")&&(e.preventDefault(),this.#e?.go(e.key==="PageUp"?-1:1))};#l=e=>{let{body:i,documentElement:r}=this.ownerDocument;(e.target===i||e.target===r)&&this.#s(e)}};function ss(e){ze(e,"pptx-ui-notes-page",()=>ns)}var ls=`
:host { display: block; position: relative; margin-bottom: 4px; }
:host([hidden]) { display: none !important; }
[hidden] { display: none !important; }
.bar {
	display: flex; align-items: center; justify-content: space-between; gap: 8px;
	font: 12px/1.2 var(--pptx-font,var(--office-font,system-ui,sans-serif)); color: var(--pptx-foreground, inherit);
}
.group {
	display: inline-flex; align-items: center; flex-wrap: wrap;
	border: 1px solid var(--pptx-border, rgba(127, 127, 127, .35)); border-radius: 4px;
	background: var(--pptx-muted, rgba(127, 127, 127, .12));
}
.sep { flex: none; width: 1px; height: 16px; margin: 0 2px; background: var(--pptx-border, rgba(127, 127, 127, .45)); }
button {
	box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
	min-width: 28px; min-height: 28px; padding: 4px 6px; border: 0; border-radius: 3px;
	background: transparent; color: inherit; font: inherit; cursor: pointer; touch-action: manipulation;
}
button:hover:not(:disabled) { background: var(--pptx-accent, rgba(127, 127, 127, .25)); }
button:disabled { cursor: not-allowed; opacity: .45; }
button:focus-visible { outline: 2px solid var(--pptx-ring, #6366f1); outline-offset: -2px; }
button.mode { min-width: 0; padding: 4px 8px; font-size: 10px; border: 1px solid var(--pptx-border, rgba(127, 127, 127, .35)); background: var(--pptx-muted, rgba(127, 127, 127, .12)); }
svg { flex: none; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2;
	stroke-linecap: round; stroke-linejoin: round; }
.popover {
	position: fixed; z-index: 60; box-sizing: border-box; width: 288px; max-width: calc(100vw - 16px);
	padding: 12px; border: 1px solid var(--pptx-border, #33334d); border-radius: 8px;
	background: var(--pptx-popover, var(--pptx-card, #1e1e2e)); color: var(--pptx-popover-foreground, var(--pptx-card-foreground, #e2e8f0));
	box-shadow: 0 8px 24px rgba(0, 0, 0, .35);
}
.popover form { display: grid; gap: 8px; }
.popover label { display: grid; gap: 2px; font-size: 10px; color: var(--pptx-muted-foreground, #a5a5b5); }
.popover input {
	box-sizing: border-box; width: 100%; min-height: 28px; padding: 4px 8px; border: 1px solid var(--pptx-border, #33334d);
	border-radius: 4px; background: var(--pptx-background, #11111b); color: var(--pptx-foreground, #e2e8f0); font: 12px var(--pptx-font,var(--office-font,system-ui,sans-serif));
}
.popover input:focus-visible { outline: 2px solid var(--pptx-ring, #6366f1); outline-offset: -1px; }
.actions { display: flex; justify-content: flex-end; gap: 8px; }
.actions button { min-width: 0; padding: 4px 10px; font-size: 11px; }
.actions .insert { background: var(--pptx-primary, #6366f1); color: var(--pptx-primary-foreground, #fff); }
@media (pointer: coarse) {
	button { min-width: 44px; min-height: 44px; }
	.popover input { min-height: 44px; font-size: 16px; }
	.actions button { min-width: 44px; }
}
@media (forced-colors: active) {
	.group, button.mode, .popover { border-color: CanvasText; background: Canvas; color: CanvasText; }
	button { color: ButtonText; }
	button:hover:not(:disabled) { forced-color-adjust: none; background: Highlight; color: HighlightText; }
	button:disabled { color: GrayText; opacity: 1; }
	button:focus-visible, .popover input:focus-visible { outline-color: Highlight; }
	.actions .insert { background: ButtonFace; color: ButtonText; border: 1px solid ButtonText; }
}
`,ds={bold:"M6 4h8a4 4 0 0 1 0 8H6z M6 12h9a4 4 0 0 1 0 8H6z",italic:"M19 4h-9 M14 20H5 M15 4 9 20",underline:"M6 4v6a6 6 0 0 0 12 0V4 M4 20h16",strike:"M16 4H9a3 3 0 0 0-2.83 4 M14 12a4 4 0 0 1 0 8H6 M4 12h16",bullet:"M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01",numbered:"M10 6h11 M10 12h11 M10 18h11 M4 6h1v4 M4 10h2 M6 18H4c0-1 2-1.5 2-2.5S5 14 4 14",indent:"m3 8 4 4-4 4 M11 12h10 M11 6h10 M11 18h10",outdent:"m7 8-4 4 4 4 M11 12h10 M11 6h10 M11 18h10",link:"M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",print:"M6 9V2h12v7 M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2 M6 14h12v8H6z"},ps='[contenteditable]:not([contenteditable="false"])';function cs(e){let i=e.getSelection();if(!i||i.rangeCount===0)return;let r=i.getRangeAt(0),t=r.commonAncestorContainer;return(t.nodeType===1?t:t.parentElement)?.closest(ps)?{range:r.cloneRange(),text:i.toString()}:void 0}function us(e,i,r){let t=e.createElement("div");t.className="popover",t.setAttribute("role","dialog"),t.hidden=!0;let a=e.createElement("form");a.noValidate=!0;let o=x=>{let T=e.createElement("label"),w=e.createElement("span"),k=e.createElement("input");return k.type="text",k.name=x,k.autocomplete="off",T.append(w,k),{label:T,caption:w,input:k}},n=o("url");n.input.placeholder="https://...",n.input.inputMode="url";let s=o("text"),l=e.createElement("div");l.className="actions";let p=e.createElement("button");p.type="button",p.className="cancel";let c=e.createElement("button");c.type="submit",c.className="insert",l.append(p,c),a.append(n.label,s.label,l),t.append(a);let b,d,u=!1,f=x=>{let T=x.composedPath();!T.includes(t)&&!(d&&T.includes(d))&&m.close(!1)},h=()=>{if(!d)return;let x=e.defaultView,T=d.getBoundingClientRect(),w=t.getBoundingClientRect(),k=x?.innerWidth??1024,I=x?.innerHeight??768,$=Math.max(8,Math.min(T.left,k-w.width-8)),E=T.top-w.height-4;t.style.left=`${$}px`,t.style.top=`${E>=8?E:Math.min(T.bottom+4,Math.max(8,I-w.height-8))}px`};a.addEventListener("submit",x=>{if(x.preventDefault(),n.input.value.trim().length===0){n.input.setAttribute("aria-invalid","true"),n.input.focus();return}let T=jr(n.input.value),w=s.input.value.trim()||T,k=b?.range,I=e.getSelection();m.close(!1),k?.startContainer.isConnected&&I&&(I.removeAllRanges(),I.addRange(k)),i(T,w)}),p.addEventListener("click",()=>m.close(!0)),t.addEventListener("keydown",x=>{x.stopPropagation(),x.key==="Escape"&&(x.preventDefault(),m.close(!0))}),n.input.addEventListener("input",()=>n.input.removeAttribute("aria-invalid"));let m={el:t,get isOpen(){return u},setLabels(x){t.setAttribute("aria-label",x("pptx.notes.insertLink")),n.caption.textContent=x("pptx.notes.linkUrl"),s.caption.textContent=x("pptx.notes.linkDisplayText"),p.textContent=x("pptx.common.cancel"),c.textContent=x("pptx.notes.insertLink")},open(x){b=cs(e),d=x,n.input.value="",n.input.removeAttribute("aria-invalid"),s.input.value=b?.text??"",t.hidden=!1,u=!0,h(),n.input.focus(),e.addEventListener("pointerdown",f,!0)},close(x){u&&(u=!1,t.hidden=!0,e.removeEventListener("pointerdown",f,!0),r(x))},dispose(){e.removeEventListener("pointerdown",f,!0)}};return m}var Po="http://www.w3.org/2000/svg",Xe=e=>({kind:"inline",command:e}),Ze=e=>({kind:"paragraph",command:e}),Lo=[{id:"bold",icon:"bold",labelKey:"pptx.notes.bold",intent:Xe("bold")},{id:"italic",icon:"italic",labelKey:"pptx.notes.italic",intent:Xe("italic")},{id:"underline",icon:"underline",labelKey:"pptx.notes.underline",intent:Xe("underline")},{id:"strike",icon:"strike",labelKey:"pptx.notes.strikethrough",intent:Xe("strikeThrough")},{id:"bullet",icon:"bullet",labelKey:"pptx.notes.bulletList",sep:!0,intent:Ze("bullet")},{id:"numbered",icon:"numbered",labelKey:"pptx.notes.numberedList",intent:Ze("numbered")},{id:"indent",icon:"indent",labelKey:"pptx.notes.indent",sep:!0,intent:Ze("indent")},{id:"outdent",icon:"outdent",labelKey:"pptx.notes.outdent",intent:Ze("outdent")},{id:"link",icon:"link",labelKey:"pptx.notes.insertLink",sep:!0},{id:"print",icon:"print",labelKey:"pptx.notes.printNotes",intent:{kind:"print"}}],hs=e=>e,bs=new Set(["ArrowLeft","ArrowRight","Home","End"]);function ms(e,i){let r=e.createElement("div");r.className="bar",r.setAttribute("role","toolbar"),r.setAttribute("aria-orientation","horizontal"),r.setAttribute("part","bar");let t=e.createElement("div");t.className="group";let a={},o,n=us(e,(d,u)=>i({kind:"link",url:d,text:u}),d=>{d&&a.link.focus()}),s=(d,u="")=>{let f=e.createElement("button");return f.type="button",f.className=u,f.dataset.notesControl=d,f.addEventListener("mousedown",h=>h.preventDefault()),a[d]=f,f};for(let d of Lo){if(d.sep){let m=e.createElement("i");m.className="sep",m.setAttribute("aria-hidden","true"),t.append(m)}let u=s(d.id),f=e.createElementNS(Po,"svg");f.setAttribute("viewBox","0 0 24 24"),f.setAttribute("aria-hidden","true");let h=e.createElementNS(Po,"path");h.setAttribute("d",ds[d.icon]),f.append(h),u.append(f),u.addEventListener("click",()=>{d.id==="link"?n.isOpen?n.close(!1):n.open(u):d.intent&&i(d.intent)}),t.append(u)}let l=s("toggleRich","mode");l.addEventListener("click",()=>i({kind:"toggle-rich"})),r.append(t,l);let p=Object.values(a),c=()=>p.filter(d=>!d.hidden&&!d.disabled),b=()=>{let d=c();(!o||!d.includes(o))&&(o=d[0]);for(let u of p)u.tabIndex=u===o?0:-1};return r.addEventListener("focusin",d=>{let u=d.composedPath()[0];u instanceof HTMLButtonElement&&p.includes(u)&&(o=u,b())}),r.addEventListener("keydown",d=>{if(d.key===" "||d.key==="Enter"){!d.ctrlKey&&!d.metaKey&&!d.altKey&&d.stopPropagation();return}if(!bs.has(d.key))return;let u=c(),f=o?u.indexOf(o):-1;if(f<0)return;d.preventDefault(),d.stopPropagation();let h=d.key==="Home"?0:d.key==="End"?u.length-1:(f+(d.key==="ArrowRight"?1:-1)+u.length)%u.length;o=u[h],b(),o.focus()}),{bar:r,popover:n.el,render(d){let u=d.translate??hs,f=d.disabled===!0;r.setAttribute("aria-label",u("pptx.notesToolbar.ariaLabel"));for(let h of Lo){let m=a[h.id],x=u(h.labelKey);m.title=x,m.setAttribute("aria-label",x),m.disabled=f||h.id!=="print"&&!d.canFormat}a.print.hidden=!d.showPrint,l.disabled=f,l.textContent=u(d.rich?"pptx.notes.plainEditor":"pptx.notes.richEditor"),l.title=u(d.rich?"pptx.notes.switchToPlainEditor":"pptx.notes.switchToRichEditor"),n.setLabels(u),n.isOpen&&(f||!d.canFormat)&&n.close(!1),b()},dispose:()=>n.close(!1)}}function fs(e){if(e.get("pptx-ui-notes-toolbar"))return;class i extends HTMLElement{model=Za;view=ms(this.ownerDocument,t=>{this.dispatchEvent(new CustomEvent("notes-request",{detail:t,bubbles:!0,composed:!0}))});constructor(){super();let t=this.attachShadow({mode:"open"});V(t,ls),t.append(this.view.bar,this.view.popover),this.view.render(this.model)}get state(){return this.model}set state(t){this.model=t,this.view.render(t)}connectedCallback(){this.view.render(this.model)}disconnectedCallback(){this.view.dispose()}}H(e,"pptx-ui-notes-toolbar",i)}var gs=`:host {
	display: flex;
	flex-direction: column;
	min-width: calc(var(--office-space-6) * 8);
	border: var(--_office-look-card-edge, var(--office-border-width) solid var(--office-border));
	border-radius: var(--_office-look-surface-radius, var(--office-radius));
	overflow: var(--_office-look-clip, visible);
	background: var(--office-background);
	color: var(--office-foreground);
	font-family: var(--office-font);
	font-size: var(--office-font-size);
	box-shadow: var(--_office-look-card-shadow, var(--office-shadow));
}
[hidden] {
	display: none !important;
}
.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
	padding: var(--office-space-1) var(--office-space-2);
	border-bottom: var(--office-border-width) solid var(--office-border);
	background: var(--office-surface);
}
.title {
	font-weight: var(--office-font-weight-bold);
}
.close {
	min-width: var(--office-control-height-xs);
	min-height: var(--office-control-height-xs);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.close:hover {
	background: var(--office-surface);
}
.close:focus-visible,
.append:focus-visible,
.tool:focus-visible,
input:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-width) * -1);
}
.outline {
	margin: 0;
	padding: var(--office-space-2);
	list-style: none;
	overflow-y: auto;
	max-height: calc(var(--office-space-6) * 10);
}
.line {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--office-space-2);
	padding-inline-start: calc(var(--level, 0) * var(--office-space-5));
}
.bullet {
	flex: none;
	width: calc(var(--office-space-1) * 1.5);
	height: calc(var(--office-space-1) * 1.5);
	border-radius: var(--office-radius-full);
	background: var(--office-foreground);
}
input {
	flex: 1;
	min-width: 0;
	min-height: var(--office-control-height-xs);
	padding: 0 var(--office-space-1);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
}
input:hover {
	border-color: var(--office-border);
}
.line[aria-selected='true'] input {
	background: var(--office-selected);
}
input::placeholder {
	color: var(--office-muted-foreground);
}
.empty {
	margin: 0;
	padding: var(--office-space-3);
	color: var(--office-muted-foreground);
}
.marker {
	flex: none;
	min-width: var(--office-space-3);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
	text-align: center;
}
.append,
.tool {
	min-height: var(--office-control-height-xs);
	padding: 0 var(--office-space-1);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.append {
	margin-inline-start: auto;
	border-color: var(--office-border);
}
.append:hover:not(:disabled),
.tool:hover:not(:disabled) {
	background: var(--office-background);
	border-color: var(--office-border);
}
.append:disabled,
.tool:disabled,
input:disabled {
	opacity: 0.45;
	cursor: not-allowed;
}
.tools,
.styles {
	display: flex;
	flex: none;
	align-items: center;
	gap: var(--office-space-1);
}
.styles {
	flex-basis: 100%;
	padding-inline-start: var(--office-space-5);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.swatch {
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-1);
}
.swatch input {
	flex: none;
	width: var(--office-space-5);
	min-height: 0;
	height: var(--office-space-4);
	padding: 0;
	border-color: var(--office-border);
	cursor: pointer;
}
.toggle.bold {
	font-weight: var(--office-font-weight-bold);
}
.toggle.italic {
	font-style: italic;
}
.toggle[aria-pressed='true'] {
	border-color: var(--office-accent);
	background: var(--office-selected);
}
.note {
	margin: 0;
	padding: 0 var(--office-space-2) var(--office-space-2);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}

/* Forced colours: selected, current and pressed states keep a system highlight. */
@media (forced-colors: active) {
	.line[aria-selected='true'] input,
	.toggle[aria-pressed='true'] {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,xs="#4472c4",vs="#ffffff";function ws(e,i,r,t,a){let o=e.canRemove!==!1,n=(s,l,p,c,b,d=l)=>F`<button
			type="button"
			class=${`tool ${s}`}
			aria-label=${`${l}: ${i}`}
			title=${d}
			?disabled=${t||c}
			@click=${b}
			>${p}</button
		>`;return F`<span class="tools"
		>${n("move-up",r.moveUp,"\u2191",e.canMoveUp===!1,()=>a("office-smartart-node-move",{id:e.id,direction:-1}))}${n("move-down",r.moveDown,"\u2193",e.canMoveDown===!1,()=>a("office-smartart-node-move",{id:e.id,direction:1}))}${e.canAddChild===!1?X:n("add-child",r.addChild,"+",!1,()=>a("office-smartart-node-add-child",{id:e.id}))}${n("remove",r.remove,"\xD7",!o,()=>a("office-smartart-node-remove",{id:e.id}),o?r.remove:r.removeUnavailable)}</span
	>`}function ys(e,i,r,t,a){let o=e.style??{},n=p=>a("office-smartart-node-style",{id:e.id,style:p}),s=(p,c,b,d)=>F`<label class=${`swatch ${p}`}
			><span>${c}</span
			><input
				type="color"
				aria-label=${`${c}: ${i}`}
				.value=${b}
				?disabled=${t}
				@change=${u=>n({[d]:u.target.value})}
		/></label>`,l=(p,c,b,d)=>F`<button
			type="button"
			class=${`tool toggle ${p}`}
			aria-label=${`${c}: ${i}`}
			aria-pressed=${o[d]?"true":"false"}
			title=${c}
			?disabled=${t}
			@click=${()=>n({[d]:!o[d]})}
			>${b}</button
		>`;return F`<span class="styles" role="group" aria-label=${i}
		>${s("fill",r.fill,o.fillColor??e.inheritedFillColor??xs,"fillColor")}${s("font",r.fontColor,o.fontColor??vs,"fontColor")}${l("bold",r.bold,"B","bold")}${l("italic",r.italic,"I","italic")}</span
	>`}var Io={title:"Type your text here",placeholder:"[Text]",close:"Close",outline:"SmartArt text",empty:"This diagram has no shapes with text.",add:"Add shape",moveUp:"Move up",moveDown:"Move down",addChild:"Add sub-item",remove:"Remove",removeUnavailable:"The layout needs this shape",fill:"Fill",fontColor:"Text",bold:"Bold",italic:"Italic"},Es=class extends J{static styles=Z(gs);static properties={closable:{type:Boolean},selected:{type:String},disabled:{type:Boolean},tools:{type:Boolean},appendDisabled:{type:Boolean,attribute:"append-disabled"}};list=[];text=Io;hints=[];focusPending=!1;focusWithin=!1;constructor(){super(),this.closable=!1,this.selected=null,this.disabled=!1,this.tools=!1,this.appendDisabled=!1,this.addEventListener("focusin",()=>this.focusWithin=!0),this.addEventListener("focusout",()=>this.focusWithin=!1)}get notes(){return this.hints}set notes(e){this.hints=e,this.requestUpdate("notes")}get nodes(){return this.list}set nodes(e){this.list=e,this.requestUpdate("nodes")}get labels(){return this.text}set labels(e){this.text={...Io,...e},this.requestUpdate("labels")}focusSelected(){let e=this.inputs();(e.find(i=>i.dataset.node===this.selected)??e[0])?.focus()}inputs(){return[...this.renderRoot.querySelectorAll("input[data-node]")]}onKey(e,i,r){let t=e.target;if(this.disabled)return;let a=o=>{e.preventDefault(),this.focusPending=!0,this.fire(o,{id:i.id})};if(e.key==="Enter")a("office-smartart-node-add");else if(e.key==="Tab")a(e.shiftKey?"office-smartart-node-promote":"office-smartart-node-demote");else if((e.key==="Backspace"||e.key==="Delete")&&t.value===""&&i.canRemove!==!1)a("office-smartart-node-remove");else if(e.key==="ArrowUp"||e.key==="ArrowDown"){let o=this.inputs()[r+(e.key==="ArrowUp"?-1:1)];if(!o)return;e.preventDefault(),o.focus()}}updated(e){let i=new Map(this.list.map(r=>[r.id,r]));for(let r of this.inputs()){let t=i.get(r.dataset.node??"")?.text??"";r.value!==t&&(r.value=t)}(this.focusPending||this.focusWithin)&&(e.has("selected")||e.has("nodes"))&&(this.focusPending=!1,this.inputs().find(r=>r.dataset.node===this.selected)?.focus())}render(){let e=this.text,i=(r,t)=>this.fire(r,t);return F`<div class="header"
				><span class="title">${e.title}</span>${this.tools?F`<button
								type="button"
								class="append"
								?disabled=${this.disabled||this.appendDisabled}
								@click=${()=>this.fire("office-smartart-node-append",{})}
								>${e.add}</button
							>`:X}${this.closable?F`<button
								type="button"
								class="close"
								aria-label=${e.close}
								title=${e.close}
								@click=${()=>this.fire("office-smartart-text-pane-close",{})}
								>×</button
							>`:X}</div
			>${this.list.length===0?F`<p class="empty">${e.empty}</p>`:F`<ul class="outline" role="tree" aria-label=${e.outline}
							>${this.list.map((r,t)=>{let a=r.label??(r.text||e.placeholder);return F`<li
									class="line"
									role="treeitem"
									aria-level=${String(r.level+1)}
									aria-selected=${r.id===this.selected?"true":"false"}
									style="--level: ${r.level}"
									>${r.marker===void 0?F`<span class="bullet" aria-hidden="true"></span>`:F`<span class="marker" aria-hidden="true">${r.marker}</span>`}<input
										type="text"
										data-node=${r.id}
										data-testid="smartart-node-text"
										placeholder=${e.placeholder}
										aria-label=${a}
										?disabled=${this.disabled}
										@focus=${()=>{this.selected!==r.id&&(this.selected=r.id,this.fire("office-smartart-node-select",{id:r.id}))}}
										@input=${o=>this.fire("office-smartart-text-change",{id:r.id,text:o.target.value})}
										@keydown=${o=>this.onKey(o,r,t)}
									/>${this.tools?[ws(r,a,e,this.disabled,i),ys(r,a,e,this.disabled,i)]:X}</li
								>`})}</ul
						>`}${this.hints.map(r=>F`<p class="note" role="note">${r}</p>`)}`}},ks=st("office-ui-smartart-text-pane",()=>Es);function Ss(e,i){return{title:`${e("pptx.smartart.textPane")} (${i})`,placeholder:e("pptx.smartArt.nodePlaceholder"),close:e("pptx.smartart.close"),outline:e("pptx.smartart.textPane"),empty:e("pptx.smartart.textPaneEmpty"),add:e("pptx.smartart.addItem"),moveUp:e("pptx.smartArt.moveUp"),moveDown:e("pptx.smartArt.moveDown"),addChild:e("pptx.smartArt.addSubItem"),remove:e("pptx.smartArt.remove"),removeUnavailable:e("pptx.smartArt.layoutMinimum"),fill:e("pptx.smartArt.fill"),fontColor:e("pptx.smartArt.text"),bold:e("pptx.textPanel.bold"),italic:e("pptx.textPanel.italic")}}var Mo=e=>e,As={"office-smartart-text-change":e=>({kind:"text",...e}),"office-smartart-node-add":e=>({kind:"add",id:e.id}),"office-smartart-node-remove":e=>({kind:"remove",id:e.id}),"office-smartart-node-promote":e=>({kind:"promote",id:e.id}),"office-smartart-node-demote":e=>({kind:"demote",id:e.id}),"office-smartart-node-add-child":e=>({kind:"addChild",id:e.id}),"office-smartart-node-move":e=>({kind:"move",...e}),"office-smartart-node-append":()=>({kind:"append"}),"office-smartart-node-style":e=>({kind:"style",id:e.id,style:e.style})};function Cs(e){if(e.get("pptx-ui-smartart-text-pane"))return;let i=Ye(We(e,ks,"office-ui-smartart-text-pane"),"pptx-ui-smartart-text-pane");class r extends i{#e={smartArtData:void 0,canEdit:!1};constructor(){super(),this.tools=!0;for(let[a,o]of Object.entries(As))this.addEventListener(a,n=>this.#i(o(n.detail)))}get state(){return this.#e}set state(a){this.#e=a,this.disabled=!a.canEdit,this.#t()}#t(){let a=this.#e.smartArtData,o=this.#e.translate??Mo;this.hidden=!a;let n=a?Qr(a,o):{lines:[],appendDisabled:!0,notes:[]};this.labels=Ss(o,n.lines.length),this.appendDisabled=n.appendDisabled,this.notes=n.notes,this.nodes=n.lines}#i(a){let o=this.#e.smartArtData;if(!o||!this.#e.canEdit)return;let n=this.#e.translate??Mo,s=ea(o,a,n("pptx.smartart.subItemShort"));if(!s)return;this.#e={...this.#e,smartArtData:s.data},s.focusNodeId&&(this.selected=s.focusNodeId),this.#t();let l=a.kind==="style"?a.style.fillColor??a.style.fontColor:void 0,p={smartArtData:s.data,...l?{recentColor:l}:{}};this.fire("pptx-smartart-data-change",p)}}H(e,"pptx-ui-smartart-text-pane",r)}function Ts(e){e.get("pptx-ui-options-dialog")||H(e,"pptx-ui-options-dialog",class extends Ye(We(e,Er,"office-ui-options-dialog"),"pptx-ui-options-dialog"){})}var Ps=`:host {
	display: inline-grid;
	grid-auto-flow: column;
	grid-template-rows: repeat(3, auto);
}

slot {
	display: contents;
}
`,Ro={"picture-adjust":[["adjust.removeBackground","removeBackground","Remove Background","crop"],["adjust.compress","compress","Compress Pictures","image"],["adjust.changePicture","changePicture","Change Picture","image"],["adjust.resetPicture","resetPicture","Reset Picture","reset"],["adjust.resetSize","resetSize","Reset Picture & Size","reset"]],"picture-styles":[["pictureStyles.border","border","Picture Border","pencil"],["pictureStyles.layout","layout","Picture Layout","layout"]],"picture-accessibility":[["accessibility.altText","altText","Alt Text","accessibility"]],"picture-arrange":[["arrange.rotateRight","rotateRight","Rotate Right 90\xB0","rotate-right"],["arrange.rotateLeft","rotateLeft","Rotate Left 90\xB0","rotate-left"],["arrange.selectionPane","selectionPane","Selection Pane","list"]]};function Ls(e){if(e.get("pptx-ui-picture-ribbon"))return;Ce(e);class i extends J{static styles=Z(Ps);static properties={family:{type:String,noAccessor:!0},state:{attribute:!1,noAccessor:!0}};controls=new Map;group="picture-adjust";model;active;focused=null;set family(t){this.group=Object.hasOwn(Ro,t)?t:"picture-adjust",this.updateControls()}get family(){return this.group}set state(t){this.active&&!t?.editable&&this.active.abort(),this.model=t,this.updateControls()}get state(){return this.model}disconnectedCallback(){super.disconnectedCallback(),this.active?.abort()}willUpdate(){this.detachedFirstRender||this.syncControls()}updateControls(){this.hasUpdated?this.requestUpdate():this.syncControls()}syncControls(){let t=this.group==="picture-adjust"||this.group==="picture-styles";t&&this.getAttribute("mode")!=="inline"?this.setAttribute("mode","inline"):!t&&this.hasAttribute("mode")&&this.removeAttribute("mode");let a=Ro[this.group];for(let[o,n]of this.controls)a.some(([,s])=>s===o)||(n.remove(),this.controls.delete(o));for(let[o,n,s,l]of a){let p=this.controls.get(n);p||(p=this.ownerDocument.createElement("pptx-ui-ribbon-command"),p.setAttribute("data-ribbon-control","pictureFormat."+o),p.setAttribute("icon",l),p.setAttribute("compact",""),p.addEventListener("command-request",()=>this.run(n)),this.controls.set(n,p),this.append(p));let c=this.label("pptx.pictureFormat."+n,s),b=this.reason(n);p.setAttribute("label",c),p.setAttribute("title",b??c),p.toggleAttribute("disabled",!!b),p.toggleAttribute("icon-only",this.group==="picture-arrange")}}render(){return F`<slot></slot>`}label(t,a){return ht(this.model?.translate,t,a)}reason(t){let a=this.model;if(t==="layout"&&(!a?.slides||!a.updateSlides))return this.label("pptx.pictureFormat.layoutUnavailable","Picture layouts cannot be created from a selection yet.");let o=a?.element;if(!(t==="altText"&&$e(o)&&a?.altText)&&!(t==="selectionPane"&&a?.selectionPane)){if(!a?.editable||!$e(o)||!Ri(o)||t==="altText"||t==="selectionPane")return this.label("pptx.pictureFormat.unavailable","Select an editable picture.");if(this.active)return this.label("pptx.pictureFormat.processing","Processing picture\u2026");if((t==="rotateRight"||t==="rotateLeft")&&!we(o,"rotate")||t==="resetSize"&&!we(o,"resize")||(t==="resetSize"||t==="resetPicture")&&(!we(o,"crop")||o.cropShape&&!we(o,"changeShapeType")))return this.label("pptx.pictureFormat.unavailable","Select an editable picture.");if((t==="removeBackground"||t==="compress"||t==="resetSize")&&(!Oi(o,t==="resetSize"&&!o.imageEffects?.backgroundRemoval)||typeof Worker!="function"||typeof OffscreenCanvas!="function"))return this.label("pptx.pictureFormat.rasterOnly","Requires a local PNG, JPEG, GIF, WebP or BMP picture and browser support for picture processing.");if((t==="removeBackground"||t==="resetPicture"||t==="resetSize")&&o.imageEffects?.backgroundRemoval&&!o.originalPictureData&&!o.originalPicturePath)return this.label("pptx.pictureFormat.originalUnavailable","The original picture is unavailable.")}}run(t){if(this.reason(t))return;let a=this.model,o=a?.element;if(!a||!$e(o))return;if(t==="altText"){a.altText?.("picture");return}if(t==="selectionPane"){a.selectionPane?.();return}if(t==="rotateRight"||t==="rotateLeft"){a.patch(o.id,Yi(o,t==="rotateRight"));return}if(t==="resetPicture"&&!o.imageEffects?.backgroundRemoval){a.patch(o.id,ui(o));return}let n=new AbortController;this.active=n,this.focused=this.controls.get(t)?.shadowRoot?.querySelector("button")??null,n.signal.addEventListener("abort",()=>{this.active=void 0,this.requestUpdate();let l=this.focused;queueMicrotask(()=>l?.focus()),this.focused=null},{once:!0}),this.requestUpdate();let s={host:this,picture:o,state:()=>this.model,text:(l,p)=>this.label(l,p),signal:n.signal,cancel:()=>n.abort()};import("./NKX2ATV6.js").then(({runPictureDialog:l})=>{s.signal.aborted||l(t,s)},()=>n.abort())}}H(e,"pptx-ui-picture-ribbon",i)}var Oo="pptx-ui-ribbon-gallery",No='pptx-ui-ribbon-group:is([data-ribbon-group^="shapeFormat."],[data-ribbon-group^="pictureFormat."],[data-ribbon-group^="tableDesign."],[data-ribbon-group^="tableLayout."],[data-ribbon-group^="chartDesign."],[data-ribbon-group^="smartArtDesign."])',Is=`
${No} ${Oo}[mode=dropdown] .trigger { border-color:transparent; background:transparent; }
${No} ${Oo}[mode=dropdown] .trigger:hover:not(:disabled) { border-color:var(--pptx-border,#374151); background:var(--pptx-accent,#33334d); }
`;function Ms(e){if(!e.getElementById("pptx-ui-gallery-styles")){let i=e.createElement("style");i.id="pptx-ui-gallery-styles",i.textContent=Is,e.head.append(i)}}function me(e,i,r){let t=e(i);return t&&t!==i?t:r}function Rs(e,i){let r=me(i,e.labelKey,e.label),t=i("pptx.gallery.more",{name:r}),a=s=>({id:s.id,label:Ma(s,i),...s.titleKey&&{title:Ra(s,i)},applied:s.applied,preview:s.previewSvg,...s.actions&&{actions:s.actions.map(l=>({id:l.id,label:me(i,l.labelKey,l.label)}))}}),o=e.command,n=o?.hintKey?me(i,o.hintKey,o.hint??r):void 0;return o&&ye(`pptx:gallery-${e.id}`,o.iconPath),{id:e.id,label:r,moreLabel:t==="pptx.gallery.more"?`More ${r}`:t,disabled:e.disabled,disabledReason:e.disabledReason??(e.disabled?n:void 0),command:o?{icon:`pptx:gallery-${e.id}`,large:o.large,hint:n??r,...o.pressed!==void 0&&{pressed:o.pressed}}:void 0,sections:e.sections.map(s=>({title:s.titleKey?me(i,s.titleKey,s.title??""):s.title,...s.list&&{list:!0},columns:s.columns,tileWidth:s.tileWidth,tileHeight:s.tileHeight,items:s.items.map(a)})),inline:Ia(e).map(a),preview:e.previewable===!0,footer:e.footer?.map(s=>({id:s.id,label:me(i,s.labelKey,s.label),...s.input&&{input:s.input},...s.value&&{value:s.value},...s.maxBytes!==void 0&&{maxBytes:s.maxBytes}}))}}function nn(e){if(e.get("pptx-ui-ribbon-gallery"))return;Ar(e);let i=e.get("office-ui-gallery"),r=Object.getOwnPropertyDescriptor(i.prototype,"state").set;class t extends i{static pickEvent="gallery-pick";static previewEvent="gallery-preview";static previewEndEvent="gallery-preview-end";static triggerAttribute="data-ribbon-gallery";static popupAttribute="data-ribbon-gallery-popup";static itemAttribute="data-gallery-item";static compactAttribute="data-pptx-compact";static get observedAttributes(){return[...i.observedAttributes,"data-ribbon-control"]}#e;#t=o=>o;constructor(){super(),this.shadowRoot&&V(this.shadowRoot,ne("pptx-ui-ribbon-gallery")),this.addEventListener("office-gallery-picture-refused",o=>{let{maxBytes:n}=o.detail,s=((n??0)/1024/1024).toFixed(1);eo(this.#t("pptx.gallery.pictureRefused",{size:s}),{t:this.#t,host:this})})}get descriptor(){return this.#e}set descriptor(o){this.#e=o,this.#l(),this.#c(),this.#p(),o?.ready?.then(n=>{n&&this.#e===o&&(this.#e=n,this.#p())})}get translateLabel(){return this.#t}set translateLabel(o){this.#t=o,this.#p()}connectedCallback(){Ms(this.ownerDocument),super.connectedCallback(),!this.#s&&this.#e?.live&&(this.descriptor=this.#e.live.rebuild())}disconnectedCallback(){super.disconnectedCallback(),this.#i.stop(),this.#s?.(),this.#s=void 0,this.#r?.abort(),this.#e?.command?.canvasTool?.end(),this.#d()}#i=new Ui(()=>this.requestUpdate());#o(o){for(let{items:n}of this.#e?.sections??[]){let s=n.find(l=>l.id===o);if(s)return s.livePreview}}liveMarkup(o){return this.#i.svg(this.#o(o.id))}tilesRendered(){let o=this.querySelector(this.open?".popup":":scope > .gallery-panel"),n=this.#e?.sections.some(({items:l})=>l.some(p=>p.livePreview));if(!o||!n||!this.isConnected){this.#i.stop();return}let s=[];for(let l of o.querySelectorAll("[data-gallery-item]")){let p=this.#o(l.getAttribute("data-gallery-item")??"");p&&s.push({element:l,draw:p})}this.#i.show(s)}#r;async#a(){this.#r?.abort();let{signal:o}=this.#r=new AbortController;return{code:await ae(de,{host:this,title:this.#e?me(this.#t,this.#e.labelKey,this.#e.label):"",translate:n=>this.#t(n),signal:o}),wanted:!o.aborted}}get open(){return super.open}set open(o){let n=o&&!this.#e?.disabled&&this.#e?.onDemand;n?Se()?(this.descriptor=n(),super.open=!0):this.#a().then(({code:s,wanted:l})=>{s&&l&&(this.open=!0)}):super.open=o}#s;#l(){this.#s?.(),this.#s=void 0;let o=this.#e?.live;o&&(this.#s=o.subscribe(()=>{this.#e?.live===o&&(this.descriptor=o.rebuild())}))}#n;#d(){this.#n&&!this.#n.session&&this.#r?.abort(),this.#n?.session?.stop(),this.#n=void 0}#c(){let o=this.#e?.disabled?void 0:this.#e?.command?.canvasTool;if(!o||!this.isConnected){o||this.#d();return}if(this.#n?.name===o.tool){this.#n.session&&(this.#n.session.color=o.color);return}this.#d();let n={name:o.tool};this.#n=n;let s=p=>{n.session=p.startTableDrawTool({anchor:this,tool:o.tool,color:this.#e?.command?.canvasTool?.color??o.color,onStroke:c=>{this.dispatchEvent(new CustomEvent("gallery-pick",{detail:{gallery:this.#e?.id??"",itemId:"stroke",action:JSON.stringify(c)},bubbles:!0,composed:!0}))},onEnd:()=>this.#e?.command?.canvasTool?.end()})},l=Se();if(l){s(l);return}this.#a().then(({code:p})=>{this.#n===n&&(p?s(p):this.#e?.command?.canvasTool?.end())})}triggerIcon(){let o=this.ownerDocument,n=this.getAttribute("data-ribbon-control");if(!this.#e?.command&&n&&Ga[n]){let c=ce(o,n);return c.setAttribute("aria-hidden","true"),c}if(this.#e?.command)return super.triggerIcon();let s=this.getAttribute("icon")??"palette",l=o.createElementNS("http://www.w3.org/2000/svg","svg");l.setAttribute("aria-hidden","true");let p=`pptx:${se[s]?s:"palette"}`;return Hi(p)||ye(p,se[s]??se.palette??""),Fi(l,p),l}#p(){r.call(this,this.#e?Rs(this.#e,this.#t):void 0);let o=this.trigger,n=o?o.parentElement:this.querySelector(".gallery-panel");this.#e&&!this.isConnected&&n&&n.parentElement!==this&&this.append(n)}}H(e,"pptx-ui-ribbon-gallery",t)}var Os=`:host {
	display: flex;
	align-self: stretch;
}

::slotted(.contextual-fields) {
	display: grid;
	grid-template-rows: repeat(3, max-content);
	grid-auto-flow: column;
	align-content: center;
	align-items: center;
	gap: 2px 8px;
	padding: 2px;
}
`;function Ns(e){if(e.get("pptx-ui-contextual-ribbon"))return;Ce(e),nn(e);class i extends J{static styles=Z(Os);static properties={group:{type:String},state:{attribute:!1,noAccessor:!0}};model;active;renderControls;canvasSelection;get state(){return this.model}set state(t){(t?.element!==this.model?.element||!t?.editable||t.slideIndex!==this.model?.slideIndex||t.element?.type==="chart"&&t.selectedIds?.length&&(t.selectedIds.length!==1||t.selectedIds[0]!==t.element.id))&&this.active?.abort(),this.model=t,this.requestUpdate()}connectedCallback(){super.connectedCallback(),this.canvasSelection=new AbortController,Pn(this,()=>this.requestUpdate(),this.canvasSelection.signal),import("./DYLUM43D.js").then(({renderContextualControls:t})=>{this.renderControls=t,this.isConnected&&this.requestUpdate()})}disconnectedCallback(){this.canvasSelection?.abort(),super.disconnectedCallback(),this.active?.abort()}begin(){this.active?.abort();let t=new AbortController;return this.active=t,t.signal}render(){return F`<slot></slot>`}updated(){if(!this.group||!this.renderControls||!this.model||!this.isConnected)return;let t={host:this,group:this.group,state:this.model,nodeIds:this.model.element?.type==="smartArt"?Ln(this,this.model.element.id):[],begin:()=>this.begin(),close:()=>this.active?.abort()};Qt(this.renderControls(t),this)}}H(e,"pptx-ui-contextual-ribbon",i)}function Ds(e){if(e.get("pptx-ui-pdf-export-dialog"))return;class i extends HTMLElement{static observedAttributes=["open"];#e;#t;#i;#o=[];#r=[];#a={selected:[]};#s=0;#l=!1;get open(){return this.hasAttribute("open")}set open(t){this.toggleAttribute("open",!!t)}get sources(){return this.#a}set sources(t){this.#a=t}get slides(){return this.#o}set slides(t){this.#o=t??[],this.#e?.reseed()}get customShows(){return this.#r}set customShows(t){this.#r=t,this.#e?.reseed()}get currentSlide(){return this.#s}set currentSlide(t){this.#s=Number.isFinite(t)?Math.max(0,Math.floor(t)):0,this.#e?.reseed()}get includeHiddenSlides(){return this.#l}set includeHiddenSlides(t){this.#l=!!t,this.#e?.reseed()}get translateLabel(){return this.#i}set translateLabel(t){t!==this.#i&&(this.#i=t,this.#e?.label())}connectedCallback(){this.#n()}disconnectedCallback(){this.#t?.abort(),this.#t=void 0}attributeChangedCallback(){this.isConnected&&this.#n()}#n(){if(!this.open){this.#t?.abort(),this.#t=void 0,this.#e?.show();return}let t=Se();t&&(this.#e??=t.createPdfExportDialogView(this,()=>this.#p())),this.#e?this.#e.show():this.#t||this.#d()}async#d(){let t=this.#t=new AbortController,a=await ae(de,{host:this,title:this.#c(),translate:this.#i,signal:t.signal});this.#t===t&&(this.#t=void 0,a?this.#n():this.#p())}#c(){let t="pptx.pdfExport.dialog.title",a=this.#i?.(t);return a&&a!==t?a:"PDF Options"}#p(){this.removeAttribute("open"),this.dispatchEvent(new CustomEvent("dialog-close",{bubbles:!0,composed:!0}))}}H(e,"pptx-ui-pdf-export-dialog",i)}function $s(e){if(e.get("pptx-ui-insert-smartart-dialog"))return;Wi(e);class i extends HTMLElement{static observedAttributes=["open"];#e;#t;#i;#o;#r;get open(){return this.hasAttribute("open")}set open(t){this.toggleAttribute("open",!!t)}get translateLabel(){return this.#i}set translateLabel(t){t!==this.#i&&(this.#i=t,this.#l())}get drawPreview(){return this.#o}set drawPreview(t){this.#o=t,this.#t&&(this.#t.drawPreview=t)}connectedCallback(){this.#s(),this.#l(),this.#c()}attributeChangedCallback(){this.isConnected&&this.#c()}#a(t,a){return ht(this.#i,t,a)}#s(){if(this.#e)return;let t=this.ownerDocument.createElement("office-ui-smartart-picker");t.itemsEditor=!0,t.drawPreview=this.#o,t.addEventListener("office-smartart-activate",()=>this.#p()),t.addEventListener("office-smartart-change",()=>this.#n()),this.#t=t,this.#e=He(this,t,()=>this.#p(),()=>this.#u())}#l(){let t=this.#t;!t||!this.#e||(t.categories=ti.map(a=>({id:a.id,label:this.#a(ga(a.id),a.label),description:this.#a(xa(a.id),a.description)})),t.layouts=Ne.map(a=>({id:a.layout,category:a.category,label:this.#a(fa(a.layout),a.label),family:a.family,defaultItems:a.defaultItems})),t.labels={categories:this.#a("pptx.insertSmartArt.categories","SmartArt categories"),layouts:this.#a("pptx.insertSmartArt.layouts","SmartArt layouts"),items:this.#a("pptx.insertSmartArt.itemsLabel","Items (one per line)")},this.#n())}#n(){!this.#t||!this.#e||this.#e.sync(this.#a("pptx.smartart.insertTitle","Insert SmartArt"),this.#a("pptx.smartart.close","Close"),this.#a("pptx.smartart.cancel","Cancel"),this.#a("pptx.smartart.insert","Insert"),this.#t.value.layout!=="")}#d(){this.#r||this.#o||(this.#r=import("./VNM4BPKJ.js").then(t=>{if(this.#o||!this.#t)return;let a=o=>this.#a(o,o);this.#t.drawPreview=(o,n)=>t.buildSmartArtInsertPreview(this.ownerDocument,a,o.id,n)}).catch(()=>{}))}#c(){let t=this.#e,a=this.#t;if(!(!t||!a||t.dialog.open===this.open)){if(this.open){let o=Ne[0];a.value={layout:o?.layout??"",items:[...o?.defaultItems??[]]},this.#d()}t.dialog.open=this.open,this.open&&a.shadowRoot?.querySelector('[role="option"][aria-selected="true"]')?.focus()}}#p(){let t=this.#t?.value,a=Ne.find(n=>n.layout===t?.layout);if(!t||!a)return;let o=t.items.length>0?t.items:[...a.defaultItems];this.dispatchEvent(new CustomEvent("insert-smartart",{detail:{layout:a.layout,items:o},bubbles:!0,composed:!0})),this.#e&&(this.#e.dialog.open=!1),this.#u()}#u(){this.removeAttribute("open"),this.dispatchEvent(new CustomEvent("dialog-close",{bubbles:!0,composed:!0}))}}H(e,"pptx-ui-insert-smartart-dialog",i)}var _s=`
:host { display: block; }
:host([hidden]) { display: none !important; }
[hidden] { display: none !important; }
.bar {
	position: relative; box-sizing: border-box; display: flex; align-items: center; gap: ${z.gap}px; width: max-content;
	padding: ${z.paddingY}px ${z.paddingX}px; border: 1px solid ${z.borderColor}; border-radius: ${z.radius}px;
	background: ${z.background}; color: #fff; box-shadow: 0 25px 50px -12px rgb(0 0 0 / 50%);
	-webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
	font: ${z.fontSize}px/${z.lineHeight}px ui-monospace, SFMono-Regular, Menlo, monospace;
}
.group { position: relative; display: flex; align-items: center; }
svg { flex: none; width: ${z.iconSize}px; height: ${z.iconSize}px; }
.timer svg { width: ${z.timerIconSize}px; height: ${z.timerIconSize}px; }
.caret svg { width: ${z.caretIconSize}px; height: ${z.caretIconSize}px; }
button {
	position: relative; box-sizing: border-box; display: flex; align-items: center; justify-content: center;
	width: ${z.buttonSize}px; height: ${z.buttonSize}px; padding: 0; border: 0; border-radius: ${z.controlRadius}px;
	background: transparent; color: rgb(255 255 255 / 70%); cursor: pointer; touch-action: manipulation;
	transition: color .15s, background-color .15s;
}
button:hover:not(:disabled) { color: #fff; background: rgb(255 255 255 / 10%); }
button:disabled { color: rgb(255 255 255 / 20%); cursor: not-allowed; }
button[aria-pressed="true"] { background: rgb(255 255 255 / 25%); color: #fff; }
button:focus-visible { outline: 2px solid var(--pptx-ring, #818cf8); outline-offset: 1px; }
button.end:hover:not(:disabled), button.clear:not(:disabled):hover { color: #f87171; }
button.caret { width: ${z.caretWidth}px; margin-left: -${z.caretOverlap}px; border-radius: 0 ${z.controlRadius}px ${z.controlRadius}px 0; color: rgb(255 255 255 / 50%); }
.swatch-bar { position: absolute; bottom: 2px; left: 50%; width: ${z.swatchBarWidth}px; height: ${z.swatchBarHeight}px; border-radius: 9999px; transform: translateX(-50%); }
.divider { flex: none; width: ${z.dividerWidth}px; height: ${z.dividerHeight}px; margin: 0 ${z.dividerMarginX}px; background: ${z.dividerColor}; }
.counter { min-width: ${z.counterMinWidth}px; padding: 0 6px; text-align: center; color: rgb(255 255 255 / 80%); font-variant-numeric: tabular-nums; -webkit-user-select: none; user-select: none; }
.timer { display: flex; align-items: center; gap: ${z.timerGap}px; padding: 0 4px; color: rgb(255 255 255 / 60%); font-variant-numeric: tabular-nums; -webkit-user-select: none; user-select: none; }
.palette {
	position: absolute; bottom: 100%; left: 50%; z-index: 1; width: max-content; margin-bottom: 8px; transform: translateX(-50%);
	display: grid; grid-template-columns: repeat(${z.paletteColumns}, ${z.swatchSize}px); gap: ${z.paletteGap}px; padding: ${z.palettePadding}px;
	border: 1px solid rgb(255 255 255 / 20%); border-radius: 8px; background: #262626; box-shadow: 0 20px 25px -5px rgb(0 0 0 / 40%);
}
button.swatch { width: ${z.swatchSize}px; height: ${z.swatchSize}px; border: 2px solid rgb(255 255 255 / 20%); border-radius: 9999px; transition: transform .15s; }
button.swatch:hover:not(:disabled) { transform: scale(1.1); background: inherit; }
button.swatch[aria-pressed="true"] { border-color: #fff; }
button.more { display: none; }
.secondary { display: contents; }
@media ${ca} {
	button.more { display: flex; }
	button.more[aria-expanded="true"] { background: rgb(255 255 255 / 25%); color: #fff; }
	.secondary {
		position: absolute; bottom: 100%; left: 50%; z-index: 1; box-sizing: border-box; display: none;
		flex-wrap: wrap; align-items: center; justify-content: center; gap: ${z.gap}px;
		width: max-content; max-width: calc(100vw - 16px); margin-bottom: 8px; padding: ${z.paddingY}px ${z.paddingX}px;
		border: 1px solid ${z.borderColor}; border-radius: ${z.radius}px; background: ${z.background};
		box-shadow: 0 25px 50px -12px rgb(0 0 0 / 50%); transform: translateX(-50%);
	}
	.secondary.open { display: flex; }
	.secondary > .divider { display: none; }
	/* The palettes open above the panel, centred on it, rather than on their tool. */
	.secondary .group { position: static; }
}
@media (pointer: coarse) { button { min-width: 44px; min-height: 44px; } button.swatch { width: 44px; height: 44px; } .palette { grid-template-columns: repeat(${z.paletteColumns}, 44px); } }
@media (forced-colors: active) {
	.bar { border-color: CanvasText; background: Canvas; color: CanvasText; }
	button, .counter, .timer { color: ButtonText; }
	button:hover:not(:disabled) { forced-color-adjust: none; background: Highlight; color: HighlightText; }
	button[aria-pressed="true"], button.swatch[aria-pressed="true"] { border: 2px solid Highlight; }
	button:focus-visible { outline-color: Highlight; }
	.divider { background: CanvasText; } .palette, .secondary { border-color: CanvasText; background: Canvas; }
}
`,zs={pen:na,highlighter:sa},Bs=e=>e,Hs="pptx.presentationToolbar.moreTools";function Fs(e,i){let r=(E,v="")=>{let L=e.createElement(E);return L.className=v,L},t=new Map,a=[],o=r("div","bar");o.setAttribute("part","bar"),o.addEventListener("click",E=>E.stopPropagation());let n,s,l=new Map,p=new Map,c=null,b=r("button","more");b.type="button",b.dataset.pptxPresentMore="",b.setAttribute("aria-expanded","false"),b.setAttribute("aria-controls","pptx-present-more"),b.append(fe(e,"ellipsis")),a.push([b,Hs]);let d=r("div","secondary");d.id="pptx-present-more",d.setAttribute("part","more-panel"),d.dataset.pptxPresentMorePanel="";let u=E=>{d.classList.toggle("open",E),b.setAttribute("aria-expanded",String(E))},f=()=>{for(let[E,{box:v}]of p)v.hidden=c!==E},h=()=>{c=null,f(),u(!1)},m=E=>{c=c===E?null:E,f()},x=()=>b.getAttribute("aria-expanded")==="true";b.addEventListener("click",()=>{let E=!x();h(),u(E)}),o.addEventListener("keydown",E=>{E.key!=="Escape"||!x()||(E.preventDefault(),E.stopPropagation(),h(),b.focus())});let T=(E,v,L,P)=>{let D=r("button",v);return D.type="button",D.dataset.pptxPresentControl=E,D.append(fe(e,L)),t.set(E,D),a.push([D,P]),D},w=null;for(let E of da){let v=E.icon,L=E.labelKey??"",P;if(E.kind==="divider")P=r("div","divider"),P.dataset.pptxPresentControl=E.id;else if(E.kind==="counter")P=n=r("span","counter"),P.dataset.pptxPresentControl=E.id;else if(E.kind==="timer")P=r("div","timer"),P.dataset.pptxPresentControl=E.id,s=r("span"),P.append(fe(e,v),s),a.push([P,L]);else{let A=E.id;if(P=T(A,E.kind==="caret"?"caret":A,v,L),A==="previous"||A==="next")P.addEventListener("click",()=>i({id:"move",direction:A==="next"?1:-1}));else if(A==="pen"||A==="highlighter"){let R=A,g=r("span","swatch-bar");l.set(R,g),P.append(g),P.addEventListener("click",()=>{h(),i({id:"tool",tool:R})}),P.addEventListener("contextmenu",y=>{y.preventDefault(),m(R)})}else if(A==="pen-color"||A==="highlighter-color"){let R=A==="pen-color"?"pen":"highlighter";P.addEventListener("click",()=>m(R))}else A==="laser"||A==="eraser"?P.addEventListener("click",()=>{h(),i({id:"tool",tool:A})}):A==="auto-advance"?P.addEventListener("click",()=>{h(),i({id:"autoAdvance"})}):A==="blackboard"?P.addEventListener("click",()=>{h(),i({id:"blackboard"})}):A==="clear"?P.addEventListener("click",()=>{h(),i({id:"clear"})}):A==="presenter-view"?P.addEventListener("click",()=>i({id:"presenterView"})):A==="end"&&P.addEventListener("click",()=>i({id:"end"}))}let D=pa.includes(E.id)?d:o;if(D===d&&!o.contains(d)&&o.append(b,d),E.id==="pen"||E.id==="highlighter")w=r("div","group"),w.append(P),D.append(w);else if((E.id==="pen-color"||E.id==="highlighter-color")&&w){let A=E.id==="pen-color"?"pen":"highlighter",R=r("div","palette");R.hidden=!0;let g=zs[A].map(y=>{let C=r("button","swatch");return C.type="button",C.dataset.color=y,C.style.backgroundColor=y,C.addEventListener("click",()=>{h(),i({id:"color",tool:A,color:y})}),C});R.append(...g),p.set(A,{box:R,swatches:g}),w.append(P,R),w=null}else D.append(P)}let k=E=>t.get(E),I=E=>{s.textContent=ra(E?Math.max(0,Date.now()-E):0)},$=(E,v)=>{let L=k("auto-advance");if(!E){L.remove();return}let P=v(ua(E));L.setAttribute("aria-label",P),L.title=P,L.dataset.state!==E&&(L.dataset.state=E,L.replaceChildren(fe(e,E==="paused"?"play":"pause"))),L.parentElement!==d&&d.querySelector('[data-pptx-present-control="timer"]')?.after(L)};return{bar:o,closePalettes:h,renderElapsed:I,render(E){let v=E.translate??Bs;for(let[D,A]of a){let R=v(A);D.setAttribute("aria-label",R),D.title=R}n.textContent=la(E.current,E.total),k("previous").disabled=E.current<=0,k("next").disabled=E.current>=E.total-1,k("clear").disabled=!(E.hasSlideAnnotations??E.hasAnnotations);let L=(D,A)=>k(D).setAttribute("aria-pressed",String(A));for(let D of["laser","pen","highlighter","eraser"])L(D,E.tool===D);L("blackboard",ia(E)),L("presenter-view",E.presenterViewActive===!0),$(E.autoAdvance,v);let P=k("presenter-view");E.presenterViewVisible!==!0?P.remove():P.isConnected||o.insertBefore(P,k("end")),l.get("pen").style.backgroundColor=E.penColor,l.get("highlighter").style.backgroundColor=E.highlighterColor;for(let[D,{swatches:A}]of p){let R=D==="pen"?E.penColor:E.highlighterColor;for(let g of A)g.setAttribute("aria-pressed",String(g.dataset.color===R)),g.setAttribute("aria-label",v(D==="pen"?"pptx.presentationToolbar.penColorValue":"pptx.presentationToolbar.highlighterColorValue",{color:g.dataset.color??""}))}I(E.startTime)}}}function js(e){if(e.get("pptx-ui-present-toolbar"))return;class i extends HTMLElement{model={current:0,total:0,tool:"none",penColor:"#ff0000",highlighterColor:"#ffff00",hasAnnotations:!1,blackout:"none",startTime:null};view=Fs(this.ownerDocument,t=>this.dispatchEvent(new CustomEvent("present-toolbar-request",{detail:t,bubbles:!0,composed:!0})));tick;onOutside=t=>{t.composedPath().includes(this.view.bar)||this.view.closePalettes()};constructor(){super();let t=this.attachShadow({mode:"open"});V(t,_s),t.append(this.view.bar)}get state(){return this.model}set state(t){this.model=t,this.render()}closePalettes(){this.view.closePalettes()}connectedCallback(){this.render(),this.ownerDocument.addEventListener("mousedown",this.onOutside,!0);let t=this.ownerDocument.defaultView;this.tick=t?.setInterval(()=>this.view.renderElapsed(this.model.startTime),1e3)}disconnectedCallback(){this.ownerDocument.removeEventListener("mousedown",this.onOutside,!0),this.ownerDocument.defaultView?.clearInterval(this.tick),this.tick=void 0}render(){let t=this.model.translate??(a=>a);this.dataset.pptxPresentToolbar="",this.setAttribute("role","toolbar"),this.setAttribute("aria-label",t("pptx.toolbar.presentationToolbarAria")),this.tabIndex=-1,this.view.render(this.model)}}H(e,"pptx-ui-present-toolbar",i)}var Gs=`
:host { display: block; }
:host([hidden]) { display: none !important; }
.strip {
	box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; gap: ${Y.stripGap}px;
	padding: ${Y.stripPaddingY}px ${Y.stripPaddingX}px; border-bottom: 1px solid var(--pptx-border, #33334d);
	background: var(--pptx-card, #1e1e2e); color: var(--pptx-foreground, #e2e8f0); font: 12px/16px var(--pptx-font,var(--office-font,system-ui,sans-serif));
}
svg { flex: none; width: ${Y.controlIconSize}px; height: ${Y.controlIconSize}px; }
button {
	box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 8px;
	min-width: ${Y.controlSize}px; height: ${Y.controlSize}px; padding: 0 8px; border: 0; border-radius: ${Y.controlRadius}px;
	background: var(--pptx-muted, #2a2a3d); color: var(--pptx-foreground, #e2e8f0); font: inherit; cursor: pointer;
	touch-action: manipulation; transition: background-color .15s, color .15s;
}
button:hover:not(:disabled):not([aria-pressed="true"]) { background: var(--pptx-accent, #33334d); }
button[aria-pressed="true"] { background: var(--pptx-primary, #6366f1); color: var(--pptx-primary-foreground, #fff); }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible { outline: 2px solid var(--pptx-ring, #6366f1); outline-offset: 1px; }
.divider { flex: none; width: ${Y.dividerWidth}px; height: ${Y.dividerHeight}px; margin: 0 ${Y.dividerMarginX}px; background: var(--pptx-border, #33334d); }
.spacer { flex: 1; }
@media (pointer: coarse) { button { min-width: 44px; height: 44px; } }
@media (forced-colors: active) {
	.strip { border-bottom-color: CanvasText; background: Canvas; color: CanvasText; }
	button { background: ButtonFace; color: ButtonText; border: 1px solid ButtonText; }
	button[aria-pressed="true"] { border: 2px solid Highlight; }
	button:hover:not(:disabled) { forced-color-adjust: none; background: Highlight; color: HighlightText; }
	button:focus-visible { outline-color: Highlight; }
	.divider { background: CanvasText; }
}
`,Vs=e=>e;function qs(e){if(e.get("pptx-ui-presenter-console"))return;class i extends HTMLElement{model={active:[],disabled:[]};shown=null;strip=this.ownerDocument.createElement("div");slots=ta.map(t=>{let a=this.ownerDocument;if(t.kind==="divider"||t.kind==="spacer"){let s=a.createElement("span");return s.className=t.kind,s.dataset.pptxPresenterControl=t.id,{control:t,node:s,icons:new Map}}let o=a.createElement("button");o.type="button",o.dataset.pptxPresenterControl=t.id;let n=new Map;for(let s of[t.icon,t.activeIcon])if(s){let l=fe(a,s);n.set(s,l)}return t.glyph&&o.append(t.glyph),o.addEventListener("click",()=>this.dispatchEvent(new CustomEvent("presenter-console-request",{detail:{id:t.id},bubbles:!0,composed:!0}))),{control:t,node:o,icons:n}});constructor(){super();let t=this.attachShadow({mode:"open"});V(t,Gs),this.strip.className="strip",this.strip.setAttribute("part","strip"),this.strip.append(...this.slots.map(a=>a.node)),t.append(this.strip)}get state(){return this.model}set state(t){this.model=t,this.render()}connectedCallback(){this.render()}render(){let t=this.model,a=t.translate??Vs;this.dataset.pptxPresenterToolbar="",this.dataset.pptxPresenterStrip="";let o=t.controls?t.controls.join(" "):null;if(o!==this.shown){this.shown=o;let n=t.controls;this.strip.replaceChildren(...this.slots.filter(s=>!n||n.includes(s.control.id)).map(s=>s.node))}for(let{control:n,node:s,icons:l}of this.slots){if(n.kind==="divider"||n.kind==="spacer")continue;let p=s,c=t.active.includes(n.id),b=c&&n.activeLabelKey?n.activeLabelKey:n.labelKey,d=b?a(b):"";p.setAttribute("aria-label",d),p.title=d,p.disabled=t.disabled.includes(n.id),n.kind==="toggle"&&p.setAttribute("aria-pressed",String(c));let u=l.get((c&&n.activeIcon?n.activeIcon:n.icon)??"");u&&p.firstElementChild!==u&&p.replaceChildren(u)}}}H(e,"pptx-ui-presenter-console",i)}var sn=Symbol.for("pptx-viewer.web-control-contract");function Ks(e,i){for(let r of i){hi(e,r);let t=e.get(r)?.[sn];if(t!==void 0&&t!==_e)throw new Error(`Incompatible ${r} contract (${t}; expected ${_e}). Use matching viewer bindings in this window.`)}}function Us(e){bi(e),Object.defineProperty(e,sn,{value:_e})}function Me(e,i){let r=i===void 0?void 0:nt(e,i);return r&&(r.motionPath||[r.entrance,r.emphasis,r.exit].some(t=>t&&t!=="none"))?r:void 0}function ln(e,i,r){return e.nativeAnimations?.find(t=>t.targetId&&t.presetClass&&t.presetId!==void 0&&(t.presetClass!=="path"||t.motionPath)&&(r===void 0?t.targetId===i:t.nodeId===r))}function Ws(e,i,r){return!!(r===void 0&&Me(e.animations??[],i)||ln(e,i,r))}function Ys(e,i,r){let t=(r===void 0?Me(e.animations??[],i):void 0)??Xs(e,ln(e,i,r));if(!t)return;let{elementId:a,...o}=t;return delete o.order,delete o.orderFromTimeline,delete o.triggerShapeId,delete o.triggerBookmark,delete o.buildTemplates,delete o.nativeAfterAnimation,delete o.nativeAfterAnimationColor,t.trigger&&["onShapeClick","onMediaBookmark","onHover"].includes(t.trigger)&&(o.trigger=De),{source:{slideId:e.id,elementId:a},effect:o}}function Xs(e,i){let{targetId:r,presetClass:t,presetId:a}=i??{};if(!i||!r||!t||a===void 0)return;let o={entr:"entrance",emph:"emphasis",exit:"exit",path:"motionPath"}[t],n=ni({presetClass:t,presetId:a})??`${t}.${a}`,s=t==="path"?i.motionPath:n;if(s)return{elementId:r,[o]:s,nativePaintTemplate:i.nodeId===void 0||!e.rawTiming?void 0:si(e.rawTiming,i.nodeId),durationMs:i.durationMs,delayMs:i.delayMs,trigger:i.interactiveSequence?i.trigger:i.startMode??i.trigger,direction:mt(n,i.presetSubtype),soundRId:i.soundRId,soundPath:i.soundPath,soundName:i.soundName,stopSound:i.stopSound}}function Zs(e,i,r){let t=e.source.slideId===i.id;if(t&&e.source.elementId===r)return;let a=i.animations??[],o=nt(a,r),n=o?o.order:Math.max(-1,...a.map(p=>p.order??0),...(i.animationTimelineAnchors??[]).map(p=>p.order))+1,s={...e.effect};!t&&s.soundRId&&(delete s.soundRId,s.soundPath||delete s.soundName);let l={...s,elementId:r,order:n};return o?a.map(p=>p===o?l:p):[...a,l]}function Js(){let e={mode:"off"},i=ct(e),r=()=>i.set(e);return{getSnapshot:i.getSnapshot,subscribe:i.subscribe,cancel:r,arm(t,a){let o=i.getSnapshot();if(o.mode!=="off"){a==="locked"&&o.mode==="once"&&i.set({mode:a,paint:o.paint});return}if(t?.commit&&t.slide){let n=Ys(t.slide,t.elementId,t.nativeEffectId);n&&i.set({mode:a,paint:n})}},apply(t,a){let o=i.getSnapshot();if(o.mode==="off"||!t?.commit||!t.slide)return;let n=Zs(o.paint,t.slide,a);n&&(o.mode==="once"&&r(),t.commit(n))}}}var Ie=["onClick","withPrevious","afterPrevious"];function Qe(e){return Ie.some(i=>i===e)}function tt(e){let i=e?.slide;if(!(!e||!i?.rawTiming))return i.nativeAnimations?.find(r=>r.nodeId!==void 0&&r.targetId&&r.presetClass&&(e.nativeEffectId!==void 0?r.nodeId===e.nativeEffectId:r.targetId===e.elementId))}function dn(e){let i=e?.slide?.animations??[],r=e?.slide?.animationTimelineAnchors??[],t=Me(i,e?.elementId);if(!e?.commit)return;let a=!t||e.nativeEffectId!==void 0?tt(e):void 0;if(e.nativeEffectId!==void 0&&!a)return;if(a?.nodeId!==void 0&&e.slide?.rawTiming&&e.slide.nativeAnimations){let l=li(e.slide.rawTiming,e.slide.nativeAnimations,a.nodeId),p=(a.interactiveSequence?a.trigger:a.startMode??a.trigger)??De;return{start:p==="afterDelay"?"afterPrevious":p,durationMs:a.durationMs??ot,delayMs:a.delayMs??0,earlier:!1,later:!1,startOptions:l.options,startRefusal:l.refusal}}if(!t)return;let o=zr(i,r),n=o.findIndex(l=>l.kind==="editor"&&l.elementId===t.elementId),s=t.trigger??De;return{start:s==="afterDelay"?"afterPrevious":s,durationMs:t.durationMs??ot,delayMs:t.delayMs??0,earlier:n>0,later:n>=0&&n+1<o.length,startOptions:Ie,startRefusal:void 0}}function Qs(e,i){if(e?.nativeEffectId!==void 0&&!tt(e))return"stale";let r=dn(e),t=e?.slide,a=t?.animations??[],o=e?.elementId,n=e?.commit;if(!r||!n)return;let s=e?.nativeEffectId!==void 0||!Me(a,o)?tt(e):void 0;if(s?.nodeId!==void 0&&t?.rawTiming&&t.nativeAnimations&&i.field!=="move"){let l=di(t.rawTiming,t.nativeAnimations,s.nodeId,i);l&&n([...a],l);return}if(o)switch(i.field){case"direction":n(tr(a,o,i.value));break;case"start":Qe(i.value)&&r.start!==i.value&&n(Ji(a,o,i.value));break;case"duration":case"delay":{if(!Number.isFinite(i.value))break;let l=i.field==="duration"?Qi:er,p=i.field==="duration"?"durationMs":"delayMs",c=l(a,o,Math.round(i.value));Me(c,o)?.[p]!==r[p]&&n(c);break}case"move":(i.value===-1&&r.earlier||i.value===1&&r.later)&&n(Br(a,e.slide?.animationTimelineAnchors??[],o,i.value));break}}function pn(e,i=new Map){for(let r of e){let t=ri(r)?r.text?.trim():void 0;i.set(r.id,r.name?.trim()||t||r.type),r.type==="group"&&pn(r.children,i)}return i}function el(e){let i=e.editing?.slide;if(!i?.rawTiming)return[];let r=oi(i.rawTiming),t=new Set(i.animationTimelineAnchors?.map(o=>o.order)),a=pn(i.elements??[]);return pi(i.nativeAnimations??[]).flatMap(({first:o})=>{let{nodeId:n,targetId:s,presetClass:l,presetId:p}=o;if(n===void 0||!s||!l||!r.has(n))return[];let c=r.get(n),b=`${l}.${p}`,d=ai(b),u=Q(e,hr(b),d?.label??Q(e,"pptx.animation.nativeEffect","PowerPoint effect"));return[{nodeId:n,clickOrder:c!==void 0&&t.has(c)?c:void 0,label:`${a.get(s)??s} \xB7 ${u}`}]})}function tl(){let e=ct({rows:[]});return{getSnapshot:e.getSnapshot,subscribe:e.subscribe,sync(i){let r=e.getSnapshot(),t=i.editing?.slide?.nativeAnimations,a=r.nativeAnimations===t;if(r.context===i&&a)return;let o=i.paneOpen&&a&&i.editing?.slide?.id===r.context?.editing?.slide?.id&&i.editing?.elementId===r.context?.editing?.elementId?r.nodeId:void 0,n=a&&r.context?.editing?.slide===i.editing?.slide&&r.context?.translate===i.translate?r.rows:el(i);e.set({nodeId:o,context:i,nativeAnimations:t,rows:n})},select(i){let r=e.getSnapshot();i!==r.nodeId&&(i!==void 0&&!r.rows.some(t=>t.nodeId===i)||e.set({...r,nodeId:i}))}}}var Ut="[data-pptx-theme-root]";function il(e,i){let r,t=e.ownerDocument.defaultView,a=b=>{let d=b instanceof Element?b.closest("[data-pptx-viewport]"):null;return d?.closest(Ut)===e?cr(b,d):null},o=b=>{if(!b.isPrimary||b.button!==0)return;let d=i.isArmed()?a(b.target):null;r=d?{pointerId:b.pointerId,elementId:d,x:b.clientX,y:b.clientY}:void 0},n=b=>{r?.pointerId===b.pointerId&&(Math.abs(b.clientX-r.x)>Pt||Math.abs(b.clientY-r.y)>Pt)&&(r=void 0)},s=b=>{if(n(b),r?.pointerId===b.pointerId){let{elementId:d}=r;r=void 0,i.isArmed()&&i.apply(d)}},l=b=>{r?.pointerId===b.pointerId&&(r=void 0)},p=b=>{if(b.detail===0&&i.isArmed()){let d=a(b.target);d&&i.apply(d)}},c=b=>{b.key==="Escape"&&i.isArmed()&&(b.preventDefault(),b.stopPropagation(),r=void 0,i.cancel())};return e.addEventListener("pointerdown",o,!0),t?.addEventListener("pointermove",n,!0),t?.addEventListener("pointerup",s,!0),t?.addEventListener("pointercancel",l,!0),e.addEventListener("click",p,!0),e.addEventListener("keydown",c,!0),()=>{e.removeEventListener("pointerdown",o,!0),t?.removeEventListener("pointermove",n,!0),t?.removeEventListener("pointerup",s,!0),t?.removeEventListener("pointercancel",l,!0),e.removeEventListener("click",p,!0),e.removeEventListener("keydown",c,!0)}}var Do=new WeakMap;function cn(e){let i=e.closest(Ut);if(!i)return;let r=Do.get(i);return r||(r=tl(),Do.set(i,r)),r}function xe(e,i,r,t){if(e.getElementById(i))return;let a=e.createElement("style");a.id=i,a.textContent=t.replace(/([^{}]+)\{/gu,(o,n)=>n.trim().startsWith("@")?o:`${n.split(",").map(s=>{let l=s.trim();return l.startsWith(":host")?l.replace(":host",r):`${r} ${l}`}).join(",")} {`),e.head.append(a)}var $o="button:not(:disabled)";function un(e,i,r){let t=e.ownerDocument,a=!1;r.setAttribute("aria-haspopup","true"),r.setAttribute("aria-expanded","false");let o=()=>[...i.querySelectorAll($o)],n=()=>{let d=e.getBoundingClientRect();i.style.width=`${Math.round(d.width)}px`,ke(i,{left:d.left,top:d.top,bottom:d.top},{gap:0})},s=d=>{d.composedPath().includes(e)||c(!1)},l=()=>c(!1),p=d=>{let u=d?"addEventListener":"removeEventListener";t[u]("pointerdown",s,!0),t.defaultView?.[u]("resize",l)};function c(d=!1){if(a){a=!1,delete e.dataset.expanded,e.style.removeProperty("width");for(let u of["width","left","top","max-height","overflow-y"])i.style.removeProperty(u);delete i.dataset.popupCapped,r.setAttribute("aria-expanded","false"),p(!1),d&&r.focus()}}let b=()=>{if(a)return;a=!0,e.style.width=`${Math.round(e.getBoundingClientRect().width)}px`,e.dataset.expanded="",r.setAttribute("aria-expanded","true"),i.scrollLeft=0,n(),p(!0);let d=o();(d.find(u=>u.getAttribute("aria-pressed")==="true")??d[0])?.focus({preventScroll:!0})};return r.addEventListener("click",()=>a?c(!0):b()),i.addEventListener("keydown",d=>{if(!a)return;let u=o(),f=u.indexOf(d.target),h=m=>{d.preventDefault(),u[(m+u.length)%u.length]?.focus()};d.key==="Escape"?(d.preventDefault(),d.stopPropagation(),c(!0)):d.key==="Tab"?c(!1):d.key==="ArrowRight"||d.key==="ArrowDown"?h(f+1):d.key==="ArrowLeft"||d.key==="ArrowUp"?h(f<0?-1:f-1):d.key==="Home"?h(0):d.key==="End"&&h(-1)}),i.addEventListener("click",d=>{a&&d.target?.closest?.($o)&&c(!0)}),{get isOpen(){return a},close:c}}var hn=`
.gallery[data-expanded] .strip { position:fixed; z-index:1300; box-sizing:border-box; flex-wrap:wrap; align-content:flex-start; overflow-x:hidden; overflow-y:auto; padding:4px; border:1px solid var(--pptx-border,#374151); border-radius:4px; background:var(--pptx-popover,var(--pptx-card,#1f1f2e)); color:var(--pptx-popover-foreground,var(--pptx-foreground,#f8fafc)); box-shadow:0 8px 24px #0005; scroll-snap-type:none; }
.gallery[data-expanded] .more { background:var(--pptx-accent,#33334d); }
@media (forced-colors: active) { .gallery[data-expanded] .strip { border-color:ButtonText; } }
`,rl=`
.gallery[data-expanded] .strip { flex-direction:column; flex-wrap:nowrap; }
.gallery[data-expanded] .column { flex-wrap:wrap; margin:0; padding:0; border:0; }
.gallery[data-expanded] .column + .column { margin-top:4px; padding-top:4px; border-top:1px solid color-mix(in srgb,var(--pptx-border,#374151) 70%,transparent); }
.gallery[data-expanded] .column::before { content:attr(aria-label); flex-basis:100%; padding:2px 4px 4px; font-size:11px; font-weight:600; }
`,al=`
:host { display:inline-flex; align-items:stretch; flex:none; color:var(--pptx-foreground,#f8fafc); font:inherit; }
.stack { display:flex; flex-direction:column; justify-content:flex-start; gap:2px; }
.gallery { display:flex; align-items:stretch; box-sizing:border-box; height:62px; border:1px solid color-mix(in srgb,var(--pptx-border,#374151) 70%,transparent); border-radius:3px; background:color-mix(in srgb,var(--pptx-muted,#2a2a3d) 30%,transparent); }
/* Whole tiles only: eight 54px effects, the rest behind More. */
.strip { display:flex; flex:none; width:min(calc(54px * 8), var(--office-ribbon-strip-max, 100vw)); min-width:0; overflow-x:auto; scrollbar-width:none; scroll-snap-type:x proximity; }
.strip::-webkit-scrollbar { display:none; }
.column { display:flex; flex:none; }
.column + .column { margin-inline-start:4px; padding-inline-start:4px; border-inline-start:1px solid color-mix(in srgb,var(--pptx-border,#374151) 70%,transparent); }
.preset { display:inline-flex; flex-direction:column; align-items:center; justify-content:flex-start; gap:3px; box-sizing:border-box; flex:none; width:54px; height:58px; padding:4px 1px 0; border:1px solid transparent; border-radius:2px; background:transparent; color:var(--pptx-foreground,#f8fafc); font:inherit; font-size:10px; line-height:12px; text-align:center; cursor:pointer; scroll-snap-align:start; }
.preset .name { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.tile-icon { width:26px; height:26px; flex:none; fill:none; stroke:currentColor; stroke-width:1.4; stroke-linecap:round; stroke-linejoin:round; forced-color-adjust:none; }
.preset[data-tone=entrance] .tile-icon { color:#10b981; fill:color-mix(in srgb,#10b981 25%,transparent); }
.preset[data-tone=emphasis] .tile-icon { color:#f59e0b; fill:color-mix(in srgb,#f59e0b 25%,transparent); }
.preset[data-tone=exit] .tile-icon { color:#ef4444; fill:color-mix(in srgb,#ef4444 25%,transparent); }
.preset[data-tone=path] .tile-icon { color:#0ea5e9; fill:none; }
.preset:hover:not(:disabled) { border-color:var(--pptx-border,#374151); background:var(--pptx-accent,#33334d); }
.preset:disabled { opacity:.35; cursor:default; }
.preset:focus-visible,.more:focus-visible,input:focus-visible { outline:2px solid var(--pptx-ring,#818cf8); outline-offset:-2px; }
.more { flex:none; width:16px; padding:0; border:0; border-inline-start:1px solid color-mix(in srgb,var(--pptx-border,#374151) 70%,transparent); background:transparent; color:inherit; cursor:pointer; }
.more:hover { background:var(--pptx-accent,#33334d); }
.more-icon { width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; transform:rotate(-90deg); }
.timing { display:grid; grid-template-columns:auto 102px auto; align-items:center; column-gap:6px; font-size:10px; }
.timing-direction { grid-column:1 / 3; grid-row:4; }
.timing-direction[hidden] { display:none; }
.timing-reorder { grid-column:3; grid-row:1 / span 3; align-self:start; }
.timing-reorder button { border:1px solid transparent; border-radius:2px; background:transparent; color:inherit; font:inherit; text-align:start; padding:4px; cursor:pointer; white-space:nowrap; }
.timing-reorder button:hover:not(:disabled) { border-color:var(--pptx-border,#374151); background:var(--pptx-accent,#33334d); }
.timing-reorder button:disabled { opacity:.4; cursor:default; }
pptx-ui-select { min-width:0; font-size:10px; }
input { box-sizing:border-box; height:24px; min-width:0; padding:0 4px; border:1px solid var(--pptx-border,#374151); border-radius:2px; background:var(--pptx-muted,#2a2a3d); color:inherit; font:inherit; font-size:10px; }
input:disabled { opacity:.4; }
input[type=number]::-webkit-inner-spin-button { opacity:1; }
.gallery { max-width:430px; }
[data-ribbon-control="animations.motionPath.gallery"] { max-width:240px; }
@media (pointer:coarse),(max-width:900px) {
	input { min-height:44px; }
}
@media (forced-colors:active) {
	.gallery,input { border-color:ButtonText; }
	.preset { border-color:ButtonText; }
}
`;function ol(e){xe(e,"pptx-ui-animations-styles","pptx-ui-ribbon-animations",al+hn+rl)}var _o="http://www.w3.org/2000/svg",nl="M5 7.5 10 12.5 15 7.5";function zo(e,i,r){let t=e.createElementNS(_o,"svg");t.setAttribute("viewBox","0 0 20 20"),t.setAttribute("aria-hidden","true"),t.setAttribute("class",r);let a=e.createElementNS(_o,"path");return a.setAttribute("d",i),t.append(a),t}function Bo(e,i,r,t,a){let o=e.createElement("div");o.className="gallery",o.dataset.ribbonControl=i,o.setAttribute("role","group");let n=e.createElement("div");n.className="strip";let s=[],l=[];t.forEach(c=>{let b=e.createElement("div");b.className="column",b.setAttribute("role","group"),s.push(b);for(let d of c.items){let u=e.createElement("button");u.type="button",u.className="preset",u.dataset.pptxCompact="",u.dataset.tone=c.tone,u.dataset.animationPreset=d.value;let f=e.createElement("span");f.className="name",u.append(zo(e,c.tone==="path"?Nt.moveRight:Nt.star,"tile-icon"),f),u.addEventListener("click",()=>a(c.key,d.value)),u.addEventListener("keydown",h=>{(h.key===" "||h.key==="Enter")&&h.stopPropagation()}),b.append(u),l.push({el:u,item:d})}n.append(b)});let p=e.createElement("button");return p.type="button",p.className="more",p.dataset.pptxCompact="",p.append(zo(e,nl,"more-icon")),o.append(n,p),un(o,n,p),{el:o,sync:c=>{o.setAttribute("aria-label",Q(c,r[0],r[1]));let b=Q(c,"pptx.animations.moreEffects","More Effects");p.setAttribute("aria-label",b),p.title=b,t.forEach((u,f)=>{s[f].setAttribute("aria-label",Q(c,u.labelKey,u.fallback))});let d=ft(c);for(let{el:u,item:f}of l){let h=Q(c,f.labelKey,f.fallback);u.querySelector(".name").textContent=h,u.title=h,u.disabled=d}}}}var sl={eventTiming:["pptx.animations.startRefusedEvent","This effect starts on a trigger, so it has no click group to join or leave."],nestedTiming:["pptx.animations.startRefusedNested","This effect sits in nested timing containers that cannot be regrouped without loss."],conditionTiming:["pptx.animations.startRefusedCondition","This effect or its group starts on a condition other than a delay, so it cannot be regrouped."],unmeasuredTiming:["pptx.animations.startRefusedUnmeasured","The previous effect repeats until a condition, so After Previous has no measurable start."]};function ll(e,i){if(!i)return e("pptx.animations.startUnsupported","This effect uses imported triggers or shared timing that limit Start changes.");let[r,t]=sl[i];return e(r,t)}var dl={onClick:["pptx.animations.onClick","On Click"],withPrevious:["pptx.animations.withPrevious","With Previous"],afterPrevious:["pptx.animations.afterPrevious","After Previous"]},Ht=0;function pl(e,i){let r=e.createElement("div");r.className="timing",Ht+=1;let t=e.createElement("pptx-ui-select");t.addEventListener("change",()=>{let f=Object.keys(Ge).find(h=>h===t.value);f&&f in Ge&&i({field:"direction",value:f})}),t.className="timing-direction";let a=e.createElement("label"),o=e.createElement("div"),n=e.createElement("pptx-ui-select");n.id=`pptx-animations-start-${Ht}`,n.dataset.ribbonControl="animations.timing.start",a.htmlFor=n.id,n.addEventListener("change",()=>{!n.disabled&&Qe(n.value)&&i({field:"start",value:n.value})}),o.style.display="contents",o.append(a,n),r.append(o);let s=(f,h)=>{let m=e.createElement("input"),x=e.createElement("label"),T="",w,k,I;return m.id=`pptx-animations-${f}-${Ht}`,x.htmlFor=m.id,m.type="number",m.min=h,m.max="10",m.step="0.001",m.dataset.ribbonControl=`animations.timing.${f}`,m.addEventListener("change",()=>{m.disabled||(i({field:f,value:m.valueAsNumber*1e3}),m.value=T)}),m.addEventListener("keydown",$=>{$.key==="Enter"&&($.stopPropagation(),m.blur())}),r.append(x,m),{caption:x,sync($,E,v,L,P){m.disabled=!E,($!==T||v!==w||L!==k||P!==I)&&(T=$,w=v,k=L,I=P,m.value=$)}}},l=s("duration","0.1"),p=s("delay","0"),c=e.createElement("div");c.className="timing-reorder stack",c.dataset.ribbonControl="animations.timing.reorder";let b=f=>{let h=e.createElement("button");return h.type="button",h.addEventListener("click",()=>i({field:"move",value:f})),c.append(h),h},d=b(-1),u=b(1);return r.append(c,t),{el:r,sync:f=>{let h=(D,A)=>Q(f,D,A),m=f.editable?dn(f.editing):void 0,x=f.editing,T=x?.nativeEffectId!==void 0?tt(x):void 0,w=T?`${T.presetClass}.${T.presetId}`:"",k=Zi(w);if(t.hidden=k.length===0,t.disabled=!f.editable||!x?.commit,t.setAttribute("aria-label",h("pptx.animation.direction","Direction")),k.length>0){let D=k.map(A=>({value:A,label:h(Ge[A],A)}));(t.options.length!==D.length||D.some(({value:A,label:R},g)=>t.options[g]?.value!==A||t.options[g]?.textContent!==R))&&t.replaceChildren(...D.map(({value:A,label:R})=>new Option(R,A))),t.value=mt(w,T?.presetSubtype)??k[0]??""}let I=m?.start??"onClick",$=(Qe(I)?Ie:[I,...Ie]).map(D=>{let A=e.createElement("option");A.value=D,A.disabled=D!==I&&!m?.startOptions.some(y=>y===D);let[R,g]=Qe(D)?dl[D]:[`pptx.animation.trigger.${D}`,D];return A.textContent=h(R,g),A});n.options.length!==$.length||$.some((D,A)=>!D.isEqualNode(n.options[A]))?(n.replaceChildren(...$),n.value=I):n.value!==I&&(n.value=I),n.disabled=!m?.startOptions.length;let E=m&&Ie.some(D=>D!==I&&!m.startOptions.some(A=>A===D))?ll(h,m.startRefusal):"";E?n.setAttribute("aria-description",E):n.removeAttribute("aria-description"),o.title=E,n.title=E,a.textContent=h("pptx.animations.start","Start"),n.setAttribute("aria-label",a.textContent),l.caption.textContent=h("pptx.animations.duration","Duration"),p.caption.textContent=h("pptx.animations.delay","Delay");let{elementId:v,slide:L,nativeEffectId:P}=f.editing??{};l.sync(m?String(m.durationMs/1e3):"0.5",!!m,v,L?.id,P),p.sync(m?String(m.delayMs/1e3):"0",!!m,v,L?.id,P),d.textContent=h("pptx.animations.moveEarlier","Move earlier"),u.textContent=h("pptx.animations.moveLater","Move later"),d.disabled=!m?.earlier,u.disabled=!m?.later}}}var re=e=>e,qt=e=>e.replace(/([a-z\d])([A-Z])/gu,"$1 $2").replace(/^./u,i=>i.toUpperCase()),cl=re({id:"animations.preview.preview",icon:"play",command:"preview",label:["pptx.animations.preview","Preview"],title:["pptx.animations.previewTooltip","Preview animation on selected element"]}),ul=re({id:"animations.advancedAnimation.addAnimation",icon:"star",add:{group:"exit",preset:"fadeOut"},caret:!0,label:["pptx.animations.exitEffects","Exit Effects"]}),hl=re({icon:"moveRight",add:{group:"motionPath",preset:nr},label:["pptx.animations.pathAnimation","Path Animation"]}),bl=re({id:"animations.animation.effectOptions",icon:"sparkles",command:"effectOptions",caret:!0,label:["pptx.animations.effectOptions","Effect Options"]}),ml=re({id:"animations.advancedAnimation.animationPane",icon:"panelRight",command:"animationPane",compact:!0,ungated:!0,label:["pptx.animations.animationPanel","Animation Panel"],title:["pptx.animations.openPanelTooltip","Open Animation Panel in Inspector"]}),fl=re({id:"animations.advancedAnimation.trigger",icon:"pointerClick",command:"trigger",compact:!0,caret:!0,label:["pptx.animations.trigger","Trigger"]}),gl=re({id:"animations.advancedAnimation.animationPainter",icon:"paintbrush",compact:!0,painter:!0,label:["pptx.animations.painter","Animation Painter"]}),xl=re({id:"animations.advancedAnimation.remove",icon:"trash",command:"remove",label:["pptx.animations.remove","Remove"],title:["pptx.animations.removeTooltip","Remove animation from selected element"]}),vl=sr.map(e=>({key:e.group,labelKey:e.labelKey,fallback:e.fallback,tone:e.group,items:e.presets.map(i=>({value:i,labelKey:ur(i),fallback:qt(i)}))})),wl=ir.map(e=>({key:e,labelKey:rr(e),fallback:qt(e),tone:"path",items:or(e).map(i=>({value:i.id,labelKey:ar(i.id),fallback:qt(i.id)}))})),yl={"animations.preview":["pptx.animations.preview","Preview"],"animations.animation":["pptx.animations.animation","Animation"],"animations.motionPath":["pptx.animation.motionPath","Motion Paths"],"animations.advancedAnimation":["pptx.animations.advanced","Advanced Animation"],"animations.timing":["pptx.animations.timing","Timing"]};function El(e,i){let{request:r,editTiming:t,armPainter:a}=i,o=new Map,n=(f,...h)=>{let m=e.createElement("pptx-ui-ribbon-group");return m.dataset.ribbonGroup=f,m.append(...h),o.set(f,m),m},s=(...f)=>{let h=e.createElement("div");return h.className="stack",h.append(...f),h},l=f=>{f.painter?a("once"):f.command?r({kind:"command",value:f.command}):f.add&&r({kind:"add",group:f.add.group,preset:f.add.preset})},p=[],c=f=>{let h=e.createElement("pptx-ui-ribbon-command");return f.id&&(h.dataset.ribbonControl=f.id),h.setAttribute("icon",f.icon),h.toggleAttribute("compact",!!f.compact),h.toggleAttribute("caret",!!f.caret),h.addEventListener("command-request",m=>{m.stopPropagation(),l(f)}),f.painter&&h.addEventListener("dblclick",()=>a("locked")),h.addEventListener("click",()=>{!f.id&&!h.hasAttribute("disabled")&&l(f)}),p.push({el:h,spec:f}),h},b=Bo(e,"animations.animation.gallery",["pptx.animations.galleryAria","Animation effects: Entrance, Emphasis, and Exit"],vl,(f,h)=>r({kind:"add",group:f,preset:h})),d=Bo(e,"animations.motionPath.gallery",["pptx.animations.motionPathGalleryAria","Motion Paths: Lines, Arcs, Turns, Shapes, and Loops"],wl,(f,h)=>r({kind:"add",group:"motionPath",preset:h})),u=pl(e,t);return{groups:[n("animations.preview",c(cl)),n("animations.animation",b.el,c(bl)),n("animations.motionPath",d.el),n("animations.advancedAnimation",c(ul),c(hl),s(c(ml),c(fl),c(gl)),c(xl)),n("animations.timing",u.el)],sync:(f,h,m)=>{let x=w=>Q(f,w[0],w[1]);for(let[w,k]of o)k.setAttribute("label",x(yl[w]));let T=ft(f);for(let{el:w,spec:k}of p){w.setAttribute("label",x(k.label)),w.setAttribute("title",x(k.title??k.label)),w.toggleAttribute("disabled",k.painter?!m:T&&!k.ungated),(k.command==="animationPane"||k.painter)&&w.setAttribute("pressed",String(k.painter?h:!!f.paneOpen));let I=k.painter?h:k.command==="animationPane"?f.paneOpen:k.command==="preview"?f.previewActive:!1;w.toggleAttribute("active",!!I)}b.sync(f),d.sync(f),u.sync(f)}}}function kl(e){if(e.get("pptx-ui-ribbon-animations"))return;class i extends HTMLElement{model={editable:!1,hasSelection:!1};painter=Js();animationPane;root=null;unsubscribe;unsubscribePane;disconnectInput;view=El(this.ownerDocument,{request:t=>{lr(this.model,t)&&this.dispatchEvent(new CustomEvent("animations-request",{detail:t,bubbles:!0,composed:!0}))},editTiming:t=>{this.model.editable&&(Qs(this.effectiveModel.editing,t)==="stale"&&(this.animationPane?.select(void 0),this.model.editing?.nativeEffectId!==void 0&&(this.state={...this.model,editing:{...this.model.editing,nativeEffectId:void 0}})),this.render())},armPainter:t=>{this.model.editable&&this.root&&this.painter.arm(this.effectiveModel.editing,t)}});get state(){return this.model}set state(t){this.model=t,this.animationPane?.sync(t),(!t.editable||!t.editing?.slide||!t.editing.commit)&&this.painter.cancel(),this.render()}connectedCallback(){ol(this.ownerDocument),this.root=this.closest(Ut),this.animationPane=cn(this),this.animationPane?.sync(this.model),this.unsubscribePane=this.animationPane?.subscribe(()=>this.render()),this.root&&(this.disconnectInput=il(this.root,{isArmed:()=>this.model.editable&&this.painter.getSnapshot().mode!=="off",apply:t=>this.painter.apply(this.effectiveModel.editing,t),cancel:this.painter.cancel})),this.unsubscribe=this.painter.subscribe(()=>{this.root?.toggleAttribute("data-pptx-animation-painter",this.painter.getSnapshot().mode!=="off"),this.render()}),this.render()}disconnectedCallback(){this.painter.cancel(),this.unsubscribe?.(),this.unsubscribePane?.(),this.unsubscribePane=void 0,this.animationPane=void 0,this.disconnectInput?.(),this.disconnectInput=void 0,this.root=null}get effectiveModel(){let t=this.animationPane?.getSnapshot().nodeId;return this.model.editing&&t!==void 0?{...this.model,editing:{...this.model.editing,nativeEffectId:t}}:this.model}render(){let t=this.effectiveModel;this.view.groups.forEach((o,n)=>{this.children[n]!==o&&this.insertBefore(o,this.children[n]??null)});let a=this.painter.getSnapshot().mode!=="off";this.view.sync(t,a,a||!!(this.root&&t.editable&&t.editing?.commit&&t.editing.slide&&Ws(t.editing.slide,t.editing.elementId,t.editing.nativeEffectId)))}}H(e,"pptx-ui-ribbon-animations",i)}var Sl=`:host {
	display: block;
	flex: 1;
	min-width: 0;
}

:host([hidden]) {
	display: none;
}

button {
	display: block;
	width: 100%;
	padding: 2px 4px;
	border: 1px solid transparent;
	border-radius: 3px;
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
	overflow-wrap: anywhere;
	cursor: pointer;
}

button:hover,
button[aria-pressed='true'] {
	background: var(--office-surface);
	color: var(--office-foreground);
}

button[aria-pressed='true'] {
	border-color: var(--office-accent);
}

@media (forced-colors: active) {
	button[aria-pressed='true'] {
		forced-color-adjust: none;
		background: Highlight;
		border-color: Highlight;
		color: HighlightText;
	}
}

:host([all]) {
	flex: none;
	max-height: 180px;
	overflow-y: auto;
}

h3 {
	margin: 4px;
	font: inherit;
	font-weight: 600;
}
`,Al=class extends J{static properties={groupOrder:{type:Number,attribute:"group-order",reflect:!0},all:zi};static styles=Z(Sl);controller;unsubscribe;connectedCallback(){this.controller=cn(this),this.unsubscribe=this.controller?.subscribe(()=>this.requestUpdate()),super.connectedCallback()}disconnectedCallback(){this.unsubscribe?.(),this.unsubscribe=void 0,this.controller=void 0,super.disconnectedCallback()}render(){let e=this.controller?.getSnapshot(),i=this.groupOrder??void 0,r=fi(this.all);if(!e||r&&(!e.context?.paneOpen||e.context.hasSelection))return F`<slot></slot>`;let t=r?e.rows:e.rows.filter(o=>o.clickOrder===i);if(!t.length)return F`<slot></slot>`;let a=r&&e.context?F`<h3>${Q(e.context,"pptx.animation.timeline","Timeline")}</h3>`:null;return F`${a}${ei(t,o=>o.nodeId,o=>F`
				<button
					type="button"
					data-native-effect-id=${o.nodeId}
					aria-pressed=${String(e?.nodeId===o.nodeId)}
					@click=${()=>this.controller?.select(o.nodeId)}
					>${o.label}</button
				>
			`)}`}},Cl=st("pptx-ui-animation-effect-rows",()=>Al),Tl="pptx-ui-ribbon-command,pptx-ui-select,button,input[type=range],summary",Pl=[" ","Enter","ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End","PageUp","PageDown"];function Ll(e,i){let r=i.target;if(i.defaultPrevented||!(r instanceof HTMLElement)||!Pl.includes(i.key))return;if(r.matches("input[type=range],pptx-ui-select[open]")){i.stopPropagation();return}if(i.altKey||i.ctrlKey||i.metaKey||i.shiftKey)return;let t=i.key==="ArrowRight"?1:i.key==="ArrowLeft"?-1:0;if(!t&&i.key!=="Home"&&i.key!=="End")return;let a=[...e.querySelectorAll(Tl)].filter(s=>!s.matches("[disabled],[aria-disabled=true]")&&s.getClientRects().length>0),o=a.indexOf(r);if(o<0)return;let n=i.key==="Home"?0:i.key==="End"?a.length-1:(o+t+a.length)%a.length;i.preventDefault(),a[n]?.focus()}var Il=`
:host { display:inline-flex; align-items:flex-start; color:var(--pptx-foreground,#f8fafc); font:inherit; }
:host([hidden]),[hidden] { display:none; }
.advanced-row { display:flex; align-items:center; flex-wrap:wrap; gap:4px; min-height:38px; padding-inline:4px; }
.advanced-row button { font:inherit; color:inherit; background:var(--pptx-background,Canvas); border:1px solid var(--pptx-border,GrayText); border-radius:4px; }
.advanced-row button[hidden] { display:none; }
.advanced-row button[aria-disabled=true] { opacity:.55; cursor:default; }
.advanced-status { max-width:180px; font-size:11px; }
.tools,.settings { display:inline-flex; align-items:flex-start; gap:2px; }
.settings { gap:8px; margin-inline-start:6px; padding-inline-start:8px; border-inline-start:1px solid color-mix(in srgb,var(--pptx-border,#374151) 80%,transparent); font-size:12px; }
label { display:flex; flex-wrap:wrap; align-items:center; gap:4px 6px; width:150px; color:var(--pptx-foreground,#f8fafc); }
label > span { flex:0 0 100%; }
button,input,summary { font:inherit; color:inherit; box-sizing:border-box; }
button,summary,input[type=color] { border:1px solid var(--pptx-border,#374151); background:var(--pptx-background,#111827); border-radius:4px; }
button,summary { cursor:pointer; }
button { min-width:28px; min-height:28px; padding:4px; display:inline-flex; align-items:center; justify-content:center; }
button:hover:not(:disabled),summary:hover { background:var(--pptx-accent,#374151); }
button[aria-pressed=true] { background:var(--pptx-primary,#6366f1); color:var(--pptx-primary-foreground,#fff); }
button:disabled,input:disabled { opacity:.4; cursor:default; }
button:focus-visible,summary:focus-visible,input:focus-visible { outline:2px solid var(--pptx-ring,#818cf8); outline-offset:2px; }
svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
details { position:relative; }
/* Pen colour: Office shows the ink colour on the tool; here a swatch sits above its caption. */
summary { box-sizing:border-box; width:56px; height:62px; padding:4px; display:flex; flex-direction:column; align-items:center; justify-content:flex-start; gap:3px; border:0; background:transparent; list-style:none; font-size:12px; line-height:15px; text-align:center; }
summary::-webkit-details-marker { display:none; }
summary[aria-disabled=true] { opacity:.4; cursor:default; }
summary::after { content:''; width:6px; height:6px; margin-top:-3px; border-right:1.5px solid currentColor; border-bottom:1.5px solid currentColor; transform:rotate(45deg) scale(.8); }
.preview { width:30px; height:30px; border:1px solid var(--pptx-border,#374151); border-radius:4px; }
.palette { box-sizing:border-box; position:fixed; z-index:1200; width:240px; max-width:calc(100vw - 16px); max-height:65vh; overflow:auto; padding:8px; background:var(--pptx-popover,#111827); border:1px solid var(--pptx-border,#374151); border-radius:var(--_office-look-menu-radius,6px); box-shadow:var(--_office-look-menu-shadow,0 8px 24px #0005); }
.swatches { display:flex; flex-wrap:wrap; gap:4px; margin:4px 0 8px; }
.swatch { width:28px; height:28px; border:1px solid var(--pptx-border,#374151); }
input[type=color] { width:30px; height:28px; padding:2px; cursor:pointer; }
input[type=range] { width:72px; accent-color:var(--pptx-primary,#6366f1); }
pptx-ui-select { font-size:11px; }
@media (pointer:coarse),(max-width:900px) {
	button,summary,input[type=color],input[type=range] { min-width:44px; min-height:44px; }
	.swatch { width:44px; height:44px; }
	.palette { width:264px; }
}
@media (forced-colors:active) {
	button,summary,input[type=color],.palette { border-color:ButtonText; }
	button[aria-pressed=true] { outline:2px solid Highlight; }
	.preview,.swatch { forced-color-adjust:none; }
}
`;function Ml(e){xe(e,"pptx-ui-draw-styles","pptx-ui-ribbon-draw",Il)}function Rl(e,i){let r=e.createElement("pptx-ui-ribbon-group");r.dataset.ribbonGroup="draw.tools";let t=e.createElement("div");t.className="tools";let a=It.map(v=>{let L=e.createElement("pptx-ui-ribbon-command");return L.dataset.ribbonControl=`draw.tools.${v.id}`,L.setAttribute("tall",""),L.setAttribute("icon-only",""),L.setAttribute("icon",v.icon),L.addEventListener("command-request",P=>{P.stopPropagation(),i({kind:"tool",value:v.id})}),t.append(L),L}),o=e.createElement("div");o.className="settings";let n=e.createElement("details");n.dataset.ribbonControl="draw.tools.penColor";let s=e.createElement("summary");s.dataset.pptxCompact="";let l=e.createElement("span");l.className="preview",l.setAttribute("aria-hidden","true");let p=e.createElement("span");s.append(l,p);let c=e.createElement("div");c.className="palette";let b=e.createElement("div");b.className="swatches";let d=e.createElement("div");d.className="swatches",d.dataset.testid="pptx-color-recent";let u=(v,L)=>{let P=e.createElement("button");return P.type="button",P.className="swatch",P.dataset.pptxCompact="",P.dataset.drawColor=v,P.title=L,P.setAttribute("aria-label",L),P.style.backgroundColor=v,P.addEventListener("click",()=>{i({kind:"color",value:v,committed:!0}),n.open=!1,s.focus()}),P};b.append(...Be.map(v=>u(v.hex,v.label)));let f=e.createElement("label"),h=e.createElement("span"),m=e.createElement("input");m.type="color",m.addEventListener("input",()=>i({kind:"color",value:m.value,committed:!1})),m.addEventListener("change",()=>i({kind:"color",value:m.value,committed:!0})),f.append(h,m),c.append(b,d,f),n.append(s,c);let x=e.createElement("label");x.dataset.ribbonControl="draw.tools.penWidth";let T=e.createElement("span"),w=e.createElement("input");w.type="range",w.min="1",w.max="16",w.step="1",w.addEventListener("input",()=>i({kind:"width",value:Number(w.value)}));let k=e.createElement("pptx-ui-select"),I=e.createElement("option");for(let v of Mt){let L=e.createElement("option");L.value=String(v),L.textContent=`${v} px`,k.append(L)}k.addEventListener("change",()=>i({kind:"width",value:Number(k.value)})),x.append(T,w,k),o.append(n,x),r.append(t,o);let $=()=>{n.open&&ke(c,s.getBoundingClientRect())};n.addEventListener("toggle",$);let E="";return{group:r,sync:v=>{r.setAttribute("label",ie(v,"pptx.ribbon.draw","Draw")),a.forEach((P,D)=>{let A=It[D],R=ie(v,A.key,A.fallback);P.setAttribute("label",R),P.setAttribute("title",R),P.setAttribute("pressed",String(v.tool===A.id)),P.toggleAttribute("active",v.tool===A.id),P.toggleAttribute("disabled",!v.editable)}),p.textContent=ie(v,"pptx.ribbon.colour","Colour"),h.textContent=ie(v,"pptx.ribbon.customColour","Custom colour"),T.textContent=ie(v,"pptx.ribbon.width","Width"),s.title=ie(v,"pptx.ribbon.penColour","Pen colour"),s.setAttribute("aria-disabled",String(!v.editable)),s.tabIndex=v.editable?0:-1,l.style.backgroundColor=v.color,m.value=v.color,w.value=String(v.width),w.setAttribute("aria-label",T.textContent),k.setAttribute("aria-label",T.textContent),Mt.some(P=>P===v.width)?I.remove():(I.value=String(v.width),I.textContent=`${v.width} px`,k.append(I)),k.value=String(v.width),m.disabled=w.disabled=k.disabled=!v.editable,b.querySelectorAll("button").forEach((P,D)=>{let A=Be[D];if(A){let R=ut(A,v.translate);P.title=R,P.setAttribute("aria-label",R)}P.disabled=!v.editable,P.setAttribute("aria-pressed",String(P.dataset.drawColor?.toLowerCase()===v.color.toLowerCase()))});let L=`${v.editable}:${v.recentColors?.join(",")??""}`;E!==L&&(d.replaceChildren(...(v.recentColors??[]).filter(P=>/^#[\da-f]{6}$/iu.test(P)).map(P=>{let D=u(P,P);return D.disabled=!v.editable,D})),E=L);for(let P of d.querySelectorAll("button"))P.setAttribute("aria-pressed",String(P.dataset.drawColor?.toLowerCase()===v.color.toLowerCase()));v.editable||(n.open=!1)},colors:n,trigger:s,placePalette:$}}function Ol(e){if(e.get("pptx-ui-ribbon-draw"))return;class i extends HTMLElement{static observedAttributes=["hidden"];advanced;loading=!1;loadStatus=this.ownerDocument.createElement("span");model={tool:"select",color:"#000000",width:3,editable:!1};request=t=>{Va(this.model,t)&&((t.kind==="tool"||t.kind==="preset")&&this.advanced?.toolChanged(),this.dispatchEvent(new CustomEvent("draw-request",{detail:t,bubbles:!0,composed:!0})),this.advanced?.sync())};view=Rl(this.ownerDocument,this.request);outside=t=>{this.contains(t.target)||(this.view.colors.open=!1)};position=()=>this.view.placePalette();escape=t=>{t.key==="Escape"&&this.view.colors.open&&(t.preventDefault(),t.stopPropagation(),this.view.colors.open=!1,this.view.trigger.focus())};constructor(){super(),this.loadStatus.className="advanced-status",this.loadStatus.setAttribute("role","status"),this.loadStatus.hidden=!0,this.view.trigger.addEventListener("click",t=>{this.model.editable||t.preventDefault()}),this.addEventListener("keydown",t=>{this.escape(t),Ll(this,t)})}get state(){return this.model}set state(t){this.model=t,this.render()}connectedCallback(){Ml(this.ownerDocument),this.render(),this.ownerDocument.addEventListener("pointerdown",this.outside),this.ownerDocument.addEventListener("keydown",this.escape),this.ownerDocument.defaultView?.addEventListener("resize",this.position),this.ownerDocument.addEventListener("scroll",this.position,!0),this.syncAdvanced()}disconnectedCallback(){this.advanced?.dispose(),this.advanced=void 0,this.view.colors.open=!1,this.ownerDocument.removeEventListener("pointerdown",this.outside),this.ownerDocument.removeEventListener("keydown",this.escape),this.ownerDocument.defaultView?.removeEventListener("resize",this.position),this.ownerDocument.removeEventListener("scroll",this.position,!0)}attributeChangedCallback(){this.syncAdvanced()}syncAdvanced(){if(this.hidden||!this.isConnected){this.advanced?.dispose(),this.advanced=void 0;return}this.loading||this.advanced||(this.loading=!0,import("./GF7GR6SK.js").then(({mountRibbonDrawAdvanced:t})=>{this.isConnected&&!this.hidden&&(this.loadStatus.hidden=!0,this.loadStatus.textContent="",this.advanced=t(this,()=>this.model,this.request))}).catch(()=>{this.isConnected&&!this.hidden&&(this.loadStatus.hidden=!1,this.renderLoadStatus())}).finally(()=>{this.loading=!1}))}renderLoadStatus(){this.loadStatus.hidden||(this.loadStatus.textContent=ie(this.model,"pptx.draw.loadFailed","Advanced Draw tools could not load."))}render(){this.contains(this.view.group)||this.append(this.view.group,this.loadStatus),this.view.sync(this.model),this.renderLoadStatus(),this.advanced?.sync()}}H(e,"pptx-ui-ribbon-draw",i)}var Nl=["pptx-ui-ribbon-home-clipboard","pptx-ui-ribbon-home-font","pptx-ui-ribbon-home-paragraph","pptx-ui-ribbon-home-editing","pptx-ui-ribbon-home-add-ins","pptx-ui-ribbon-home-slides","pptx-ui-ribbon-home-drawing","pptx-ui-ribbon-home-arrange-align","pptx-ui-ribbon-home-arrange-flip","pptx-ui-ribbon-home-arrange-order","pptx-ui-ribbon-home-arrange-edit","pptx-ui-ribbon-home-font-picker","pptx-ui-ribbon-home-arrange-painter","pptx-ui-ribbon-home-arrange-shape","pptx-ui-ribbon-home-picture-size","pptx-ui-ribbon-home-chart-selection"],Dl=`
:host { display:contents; }
.home { display:contents; }
.slot[hidden] { display:none !important; }
.free pptx-ui-select, .wrap pptx-ui-select { flex:none; }
/* Groups the element renders itself (Clipboard, Slides): Office's column of rows over a caption. */
.group { position:relative; box-sizing:border-box; display:flex; flex-direction:column; align-items:stretch; justify-content:space-between; min-height:84px; padding:3px 6px 0; }
.group::after { content:''; position:absolute; top:6px; bottom:6px; right:0; width:1px; background:color-mix(in srgb,var(--pptx-border,#475569) 80%,transparent); }
.row { display:flex; align-items:flex-start; gap:2px; flex:1; }
.wrap { display:inline-flex; align-items:center; gap:2px; }
.free { display:inline-flex; align-items:flex-start; gap:2px; }
.slot { position:relative; display:inline-flex; align-items:center; }
.slot[hidden] { display:none !important; }
.text { white-space:nowrap; }
.caption { padding-top:0; color:var(--pptx-muted-foreground,#94a3b8); font-size:11px; line-height:16px; text-align:center; white-space:nowrap; }
/* Clusters are plain flow containers: Office buttons are flat and joined by position, not by a pill. */
.cluster { display:inline-flex; align-items:center; gap:0; }
.cluster[data-stack] { flex-direction:column; align-items:stretch; justify-content:flex-start; gap:0; }
.cluster[data-stack] > button.b { height:22px; min-height:22px; }
.home:not([data-grouped]) .cluster, .home:not([data-grouped]) .free { display:contents; }
button.b { box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center; min-width:28px; height:24px; padding:0 6px; border:0; border-radius:4px; background:transparent; color:var(--pptx-foreground,#f8fafc); font:inherit; font-size:12px; line-height:16px; gap:6px; white-space:nowrap; cursor:pointer; }
button.b[hidden] { display:none !important; }
button.b svg { width:16px; height:16px; flex:none; stroke-width:1.5; }
button.b svg.chev { width:10px; height:10px; stroke-width:2.2; }
.cluster[data-stack] > button.b, .cluster[data-stack] > .slot > button.b { justify-content:flex-start; }
/* Large command: a 32px glyph over a one- or two-line caption, chevron beneath. */
button.b[data-size=large] { flex-direction:column; justify-content:flex-start; min-width:48px; height:66px; padding:3px 6px; gap:2px; line-height:15px; }
button.b[data-size=large] svg:not(.chev) { width:32px; height:32px; stroke-width:1.35; }
button.b[data-size=large] svg.chev { width:9px; height:9px; margin-top:-1px; }
/* The split halves (New Slide): glyph and caption press the main action, the strip below opens the menu. */
.slot[data-pptx-chrome=split-button][data-split-size=large] { flex-direction:column; align-items:stretch; }
.slot > button.b[data-pptx-chrome=split-main][data-size=large] { height:52px; min-width:56px; border-radius:4px 4px 0 0; }
/* WCAG 2.5.8: a 24px target whose face stays 14px tall; the clear 10px below hangs into the group label. */
.slot > button.b[data-pptx-chrome=split-caret][data-size=caret] { min-width:0; height:24px; padding:0; border-radius:0 0 4px 4px; border-left:0; align-self:stretch; border-bottom:10px solid transparent; margin-bottom:-10px; background-clip:padding-box !important; }
.slot > button.b[data-pptx-chrome=split-caret][data-size=caret] svg { width:10px; height:10px; stroke-width:2.2; }
.slot > button.b[data-pptx-chrome=split-caret]:not([data-size]) { min-width:16px; padding:0 2px; border-radius:0 4px 4px 0; align-self:stretch; height:auto; }
.slot > button.b[data-pptx-chrome=split-caret]:not([data-size]) svg { width:10px; height:10px; }
button.b:hover:not(:disabled) { background:var(--pptx-accent,#33334d); }
button.b:active:not(:disabled) { background:color-mix(in srgb,var(--pptx-accent,#33334d) 70%,var(--pptx-primary,#6366f1)); }
button.b[aria-pressed=true] { background:color-mix(in srgb,var(--pptx-primary,#6366f1) 22%,transparent); box-shadow:inset 0 0 0 1px var(--pptx-primary,#6366f1); }
button.b:disabled { opacity:.4; cursor:default; }
button.b:focus-visible { outline:2px solid var(--pptx-ring,#818cf8); outline-offset:-2px; }
/* Row placement for the shared buttons that sit among native controls (see home-rows-css). */
[data-ribbon-control="home.font.increaseFontSize"] { order:3; }
[data-ribbon-control="home.font.decreaseFontSize"] { order:4; }
[data-ribbon-control="home.font.clearFormatting"] { order:5; }
[data-ribbon-control="home.font.bold"] { order:10; }
[data-ribbon-control="home.font.italic"] { order:11; }
[data-ribbon-control="home.font.underline"] { order:12; }
[data-ribbon-control="home.font.shadow"] { order:13; }
[data-ribbon-control="home.font.strikethrough"] { order:14; }
[data-ribbon-control="home.paragraph.decreaseIndent"] { order:3; }
[data-ribbon-control="home.paragraph.increaseIndent"] { order:4; }
[data-ribbon-control="home.paragraph.alignLeft"] { order:10; }
[data-ribbon-control="home.paragraph.alignCenter"] { order:11; }
[data-ribbon-control="home.paragraph.alignRight"] { order:12; }
[data-ribbon-control="home.paragraph.justify"] { order:13; }
[data-ribbon-control="home.drawing.shapes"] { order:1; }
[data-ribbon-control="home.drawing.arrange"] { order:2; }
[data-ribbon-control="home.drawing.shapeFill"] { order:4; }
[data-ribbon-control="home.drawing.shapeOutline"] { order:5; }
input.num { box-sizing:border-box; width:52px; height:26px; padding:0 4px; border:1px solid var(--pptx-border,#475569); border-radius:4px; background:var(--pptx-muted,#2a2a3d); color:var(--pptx-foreground,#f8fafc); font:inherit; font-size:11px; text-align:center; }
input.num:disabled { opacity:.4; }
input.num:focus-visible { outline:2px solid var(--pptx-ring,#818cf8); outline-offset:-2px; }
.popup { box-sizing:border-box; position:fixed; z-index:1200; max-width:calc(100vw - 16px); max-height:min(70vh,520px); overflow:auto; padding:4px 0; border:1px solid var(--pptx-border,#475569); border-radius:var(--_office-look-menu-radius,8px); background:var(--pptx-popover,#111827); color:var(--pptx-popover-foreground,#f8fafc); box-shadow:var(--_office-look-menu-shadow,0 8px 24px #0006); font-size:12px; }
.popup[hidden] { display:none; }
[data-ribbon-control="home.drawing.arrange"] > .popup:not([hidden]) {
	display:flex; flex-direction:column; width:min(248px,calc(100vw - 16px));
}
[data-ribbon-control="home.drawing.arrange"] > .popup > * { flex:none; }
[data-ribbon-control="home.drawing.arrange"] > .popup .item .label { white-space:normal; }
.popup[role=dialog] { padding:8px; }
.popup.grid:not([hidden]) { display:grid; grid-template-columns:repeat(8,30px); gap:2px; padding:6px; max-height:min(70vh,520px); }
.popup.grid .heading { grid-column:1 / -1; padding:6px 2px 2px; }
.popup.grid button.item.cell { width:30px; min-width:0; height:30px; padding:0; justify-content:center; border-radius:4px; }
.popup.grid button.item.cell svg { width:20px; height:20px; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
.popup .heading { padding:6px 12px 2px; font-size:10px; font-weight:600; color:var(--pptx-muted-foreground,#94a3b8); }
.popup[role=dialog] .heading { padding:4px 0 2px; }
.popup hr { margin:4px 0; border:0; height:1px; background:var(--pptx-border,#475569); }
.popup button.item { box-sizing:border-box; display:flex; align-items:center; gap:8px; width:100%; min-width:120px; padding:6px 12px; border:0; background:transparent; color:inherit; font:inherit; text-align:left; cursor:pointer; }
.popup button.item:hover:not(:disabled), .popup button.item:focus-visible { background:var(--pptx-accent,#33334d); outline:0; }
.popup button.item:disabled { opacity:.4; cursor:default; }
.popup button.item svg { width:14px; height:14px; flex:none; fill:none; stroke:currentColor; stroke-width:1.2; }
.popup button.item .label { flex:1; white-space:nowrap; }
.popup button.item .mark { margin-left:auto; color:var(--pptx-primary,#6366f1); }
.popup .theme-grid { display:grid; gap:2px; justify-content:start; margin-bottom:4px; }
.popup .std-grid { display:grid; grid-template-columns:repeat(6,20px); gap:4px; margin-bottom:6px; }
.popup .recent { display:flex; flex-wrap:wrap; align-items:center; gap:4px; margin-top:4px; font-size:9px; color:var(--pptx-muted-foreground,#94a3b8); }
.popup button.sw { box-sizing:border-box; width:16px; height:16px; min-width:0; min-height:0; padding:0; border:1px solid var(--pptx-border,#475569); border-radius:3px; cursor:pointer; }
.popup .std-grid button.sw, .popup .recent button.sw { width:20px; height:20px; }
.popup button.sw:hover:not(:disabled) { transform:scale(1.15); }
.popup button.sw[aria-pressed=true] { border-color:var(--pptx-primary,#6366f1); box-shadow:0 0 0 1px var(--pptx-primary,#6366f1); }
.popup button.sw:focus-visible { outline:2px solid var(--pptx-ring,#818cf8); outline-offset:1px; }
.popup button.custom { width:100%; padding:4px 0; border:0; background:transparent; color:var(--pptx-muted-foreground,#94a3b8); font:inherit; font-size:10px; cursor:pointer; }
.popup button.custom:hover { color:var(--pptx-foreground,#f8fafc); }
.popup .custom-input { position:absolute; width:1px; height:1px; opacity:0; pointer-events:none; }
.popup[data-testid=layout-gallery-menu] { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; width:620px; padding:12px; }
.popup[data-testid=layout-gallery-menu][hidden] { display:none; }
.popup[data-testid=layout-gallery-menu] button.item.templates { grid-column:1 / -1; width:auto; border-top:1px solid var(--pptx-border,#475569); border-radius:0; margin-top:4px; }
.popup .empty { grid-column:1 / -1; margin:0; padding:12px 8px; color:var(--pptx-muted-foreground,#94a3b8); }
.popup button.tile { display:flex; flex-direction:column; align-items:center; gap:4px; min-width:0; padding:4px; border:2px solid transparent; border-radius:4px; background:transparent; color:inherit; font:inherit; cursor:pointer; }
.popup button.tile:hover { background:var(--pptx-accent,#33334d); }
.popup button.tile[aria-current=true] { border-color:var(--pptx-primary,#6366f1); background:color-mix(in srgb,var(--pptx-primary,#6366f1) 12%,transparent); }
.popup button.tile:focus-visible { outline:2px solid var(--pptx-ring,#818cf8); }
.popup .thumb { position:relative; flex:none; overflow:hidden; border:1px solid color-mix(in srgb,var(--pptx-border,#475569) 70%,transparent); border-radius:2px; box-shadow:0 1px 2px #0004; }
.popup .surface { position:absolute; left:0; top:0; transform-origin:top left; overflow:hidden; }
.popup .frame { position:absolute; box-sizing:border-box; border:0 dashed color-mix(in srgb,var(--pptx-muted-foreground,#94a3b8) 70%,transparent); background:color-mix(in srgb,var(--pptx-background,#111827) 20%,transparent); }
.popup .name { width:100%; overflow:hidden; text-align:center; text-overflow:ellipsis; white-space:nowrap; }
button.b[hidden] { display:none !important; }
@media (pointer:coarse),(max-width:900px) {
	button.b { min-width:44px !important; min-height:44px !important; }
	input.num { min-height:44px; }
	.popup button.item { min-height:44px; }
	.popup button.sw { min-width:28px; min-height:28px; }
}
@media (max-width:700px) { .popup[data-testid=layout-gallery-menu] { grid-template-columns:repeat(2,minmax(0,1fr)); width:min(620px,calc(100vw - 16px)); } }
@media (forced-colors:active) {
	.popup { border:1px solid ButtonText; background:Canvas; color:CanvasText; }
	.popup button.item:hover:not(:disabled), .popup button.item:focus-visible { outline:2px solid Highlight; }
	.popup button.tile[aria-current=true], .popup button.sw[aria-pressed=true] { outline:2px solid Highlight; }
	.cluster { border:1px solid ButtonText; }
	button.b[aria-pressed=true] { outline:2px solid Highlight; outline-offset:-2px; }
	button.b:disabled { color:GrayText; }
}
`;function $l(e){for(let i of Nl)xe(e,`${i}-styles`,i,Dl)}var _l=`/* The Home view is light DOM (scoped document styles); the shadow root only slots it. */
:host {
	display: contents;
}

slot {
	display: contents;
}
`;function Re(e,i,r,t){let a=e.createElement("button");return a.type="button",a.className="b",i.testId&&!t&&(a.dataset.testid=i.testId),i.danger&&(a.dataset.tone="danger"),a.addEventListener("mousedown",o=>o.preventDefault()),a.addEventListener("keydown",o=>{(o.key===" "||o.key==="Enter")&&o.stopPropagation()}),a.addEventListener("click",()=>{if(!a.disabled){let o={id:i.id};(t??i.part)&&(o.part=t??i.part),r(o)}}),a}function rt(e,i,r){if(r.icon!==!1&&i.append(ce(e,r.icon??r.id)),r.text){let t=e.createElement("span");t.className="text",i.append(t)}if(r.colour?.bar){let t=e.createElement("span");t.className="bar",t.dataset.pptxChrome="color-swatch",i.append(t)}if(r.large&&(i.dataset.size="large"),r.chevron||r.large&&r.popup){let t=ce(e,"home.slides.caret");t.classList.add("chev"),i.append(t)}for(let[t,a]of Object.entries(r.attrs??{}))i.setAttribute(t,a)}function Oe(e,i,r,t,a={}){let o=a.caret&&i.caret?i.caret:i,n=j(r,o.labelKey,o.fallback),s=!a.caret&&i.text?j(r,i.text.key,i.text.fallback):void 0,l=t?.disabled&&i.hintKey&&!a.caret?j(r,i.hintKey,n):n;e.title=l,e.setAttribute("aria-label",s??n);let p=e.querySelector(".text");p&&s!==void 0&&(p.textContent=s),e.disabled=!!t?.disabled,a.hideSelf!==!1&&(e.hidden=!!t?.hidden),t?.pressed===void 0?(e.removeAttribute("aria-pressed"),delete e.dataset.active):(e.setAttribute("aria-pressed",String(t.pressed)),i.testId&&!a.caret&&(e.dataset.active=String(t.pressed)));let c=e.querySelector(".bar");c&&(c.style.backgroundColor=typeof t?.value=="string"?t.value:"")}function zl(e,i){return e.swatches==="office"?Be.map(r=>({hex:r.hex,label:ut(r,i.translate)})):(e.swatches==="shape"?Bi:Da).map(r=>{let t=e.swatchLabelPrefix?`${e.swatchLabelPrefix} ${r}`:r;return{hex:r,label:e.swatchLabelKey?j(i,e.swatchLabelKey,t,{hex:r}):t}})}function Bl(e,i,r,t,a,o,n){let s=typeof a=="string"?a.toLowerCase():void 0,l=(u,f)=>{let h=e.createElement("div");return h.className="heading",h.textContent=j(o,u,f),h},p=(u,f,h,m)=>{let x=e.createElement("button");return x.type="button",x.className="sw",x.dataset.pptxCompact="",x.title=f,x.setAttribute("aria-label",f),x.setAttribute("aria-pressed",String(h)),x.style.backgroundColor=u,x.addEventListener("mousedown",T=>T.preventDefault()),x.addEventListener("click",m),x},c=[],b=r.theme?Ti(t?.themeColors,o.translate):[];if(b.length>0){let u=Pi(b,t?.selectedRef,s),f=e.createElement("div");f.className="theme-grid",f.style.gridTemplateColumns=`repeat(${b.length}, auto)`;for(let h of Ii(b))for(let m of h){if(!m){f.append(e.createElement("span"));continue}let x=p(m.hex,m.label,u===m,()=>{let T=Li(m);n(T.hex,T.ref)});x.dataset.themeSwatch=m.ref.scheme,f.append(x)}c.push(l("pptx.colorPicker.themeColors","Theme Colors"),f)}let d=e.createElement("div");d.className="std-grid";for(let{hex:u,label:f}of zl(r,o))d.append(p(u,f,s===u.toLowerCase(),()=>n(u)));if(c.push(l("pptx.colorPicker.standardColors","Standard Colors"),d),t?.recent?.length){let u=e.createElement("div");u.className="recent",u.dataset.testid="pptx-color-recent";let f=j(o,"pptx.colorPicker.recentColors","Recent Colors");u.setAttribute("aria-label",f);let h=e.createElement("span");h.textContent=f,u.append(h);for(let m of t.recent)u.append(p(m,m,s===m.toLowerCase(),()=>n(m)));c.push(u)}if(r.custom){let u=e.createElement("input");u.type="color",u.className="custom-input",u.tabIndex=-1,u.value=/^#[0-9a-f]{6}$/iu.test(s??"")?s:"#000000",u.addEventListener("change",()=>n(u.value));let f=e.createElement("button");f.type="button",f.className="custom",f.textContent=j(o,"pptx.ribbon.customColour","Custom colour..."),f.addEventListener("mousedown",h=>h.preventDefault()),f.addEventListener("click",()=>u.click()),c.push(f,u)}i.replaceChildren(...c)}var Hl=128,Fl=72;function jl(e,i){let r=e.previews;return r instanceof Map?r.get(i):r?.[i]}function Gl(e,i,r,t,a,o){let n=[];i.dataset.testid="layout-gallery-menu";let s=[];if(!r||r.layouts.length===0){let l=e.createElement("p");l.className="empty",l.textContent=j(t,"pptx.layoutGallery.empty","No layouts available"),s.push(l)}for(let l of r?.layouts??[]){let p=dr(l,r?.current),c=r?jl(r,l.path):void 0,b=pr(c,Hl,Fl),d=e.createElement("button");d.type="button",d.className="tile",d.dataset.layoutPath=l.path,d.dataset.pptxCompact="",p&&d.setAttribute("aria-current","true");let u=j(t,"pptx.layoutGallery.current","Current layout");d.title=p?`${l.name} (${u})`:l.name;let f=e.createElement("div");f.className="thumb",f.style.width=`${b.boxWidth}px`,f.style.height=`${b.boxHeight}px`,f.style.backgroundColor=b.backgroundColor;let h=e.createElement("div");h.className="surface",h.style.width=`${b.surfaceWidth}px`,h.style.height=`${b.surfaceHeight}px`,h.style.transform=`scale(${b.scale})`;for(let[x,T]of Object.entries(b.background))h.style.setProperty(x,String(T));if(c&&a){let x=a(c,b,h);x&&n.push(x)}for(let x of b.frames){let T=e.createElement("div");T.className="frame",T.style.cssText=`left:${x.left}px;top:${x.top}px;width:${x.width}px;height:${x.height}px;border-width:${b.frameBorderWidth}px`,h.append(T)}f.append(h);let m=e.createElement("span");m.className="name",m.textContent=l.name,d.append(f,m),d.addEventListener("mousedown",x=>x.preventDefault()),d.addEventListener("click",()=>o(l.path)),s.push(d)}return i.replaceChildren(...s),()=>{for(let l of n.splice(0))l()}}function Vl(e,i,r,t){let a=r.controls["home.slides.slideTemplates"];if(a?.hidden)return;let o=e.createElement("button");o.type="button",o.className="item templates",o.dataset.pptxCompact="",o.dataset.ribbonControl="home.slides.slideTemplates",o.disabled=!!a?.disabled,o.textContent=j(r,"pptx.home.slideTemplatesMenu","Slide Templates..."),o.addEventListener("mousedown",n=>n.preventDefault()),o.addEventListener("click",t),i.append(o)}var it="http://www.w3.org/2000/svg";function ql(e,i){let[,r]=i.split(":"),[t,a=""]=(r??"").split("|"),o=Dt[t];if(!o)return;let n=e.createElementNS(it,"svg");n.setAttribute("viewBox","0 0 16 16"),n.setAttribute("aria-hidden","true"),n.style.transform=$t(a);let s=e.createElementNS(it,"path");return s.setAttribute("d",o),n.append(s),n}function Kl(e,i){let r=e.createElementNS(it,"svg");r.setAttribute("viewBox",gt),r.setAttribute("aria-hidden","true");let t=e.createElementNS(it,"path");return t.setAttribute("d",i),r.append(t),r}function Ul(e,i,r,t,a,o,n=!1){i.classList.toggle("grid",n);let s=[],l,p=!n&&(a!==void 0||r.some(c=>c.checked!==void 0));for(let c of r){let b=c.groupKey?j(t,c.groupKey,c.group??""):c.group;if(c.separator&&b===l){let x=e.createElement("hr");x.setAttribute("role","separator"),s.push(x)}if(b!==void 0&&b!==l){let x=e.createElement("div");x.className="heading",x.setAttribute("role","presentation"),x.textContent=b,s.push(x)}l=b;let d=e.createElement("button");d.type="button",d.className="item",d.dataset.value=c.value,d.disabled=!!c.disabled;let u=c.label??j(t,c.labelKey??"",c.fallback??c.value),f=c.checked??(a!==void 0&&String(a)===c.value);d.setAttribute("role",p?"menuitemradio":"menuitem"),p&&d.setAttribute("aria-checked",String(f));for(let[x,T]of Object.entries(c.attrs??{}))d.setAttribute(x,T);let h=c.thumb?Kl(e,c.thumb):c.icon?.startsWith("shape:")?ql(e,c.icon):void 0;if(h&&d.append(h),c.disabled&&(c.descriptionKey||c.description)&&(d.title=j(t,c.descriptionKey??"",c.description??""),d.setAttribute("aria-description",d.title)),n&&c.thumb){let x=c.disabled&&(c.descriptionKey||c.description);d.classList.add("cell"),d.setAttribute("aria-label",u),d.title=x?`${u}
${j(t,c.descriptionKey??"",c.description??"")}`:u,d.addEventListener("mousedown",T=>T.preventDefault()),d.addEventListener("click",()=>o(c.value)),s.push(d);continue}let m=e.createElement("span");if(m.className="label",m.textContent=u,c.fontFamily&&(m.style.fontFamily=c.fontFamily),d.append(m),f){let x=e.createElement("span");x.className="mark",x.setAttribute("aria-hidden","true"),x.textContent="\u2022",d.append(x)}d.addEventListener("mousedown",x=>x.preventDefault()),d.addEventListener("click",()=>o(c.value)),s.push(d)}i.replaceChildren(...s)}var Wl='button:not(:disabled), [role="menuitem"]:not(button, [aria-disabled="true"]), input';function Ft(e){return[...e.querySelectorAll(Wl)].filter(i=>i.ownerDocument.defaultView?.getComputedStyle(i).display!=="none")}function Yl(e,i,r,t,a,o){let n=e.createElement("section");n.className="popup",n.hidden=!0;let s=!1,l=!1;n.addEventListener("click",m=>l=m.detail===0,!0);let p=()=>{s&&ke(n,i.getBoundingClientRect())},c=m=>{m.composedPath().includes(n)||p()},b=m=>{m.composedPath().includes(i)||f(!1)},d=m=>{m.key==="Escape"?(m.preventDefault(),m.stopPropagation(),f(!0)):m.key==="Tab"&&f(!1)},u=m=>{let x=e.defaultView,T=m?"addEventListener":"removeEventListener";e[T]("pointerdown",b,!0),e[T]("keydown",d,!0),x?.[T]("resize",p),e[T]("scroll",c,!0)};function f(m=!1){if(!s)return;s=!1;let x=n.contains(e.activeElement);n.hidden=!0,n.removeAttribute("role"),r.setAttribute("aria-expanded","false"),u(!1),m?r.focus():x&&r.focus({preventScroll:!0,focusVisible:!1}),o(!1)}function h(){s||(s=!0,n.hidden=!1,n.setAttribute("role",t),n.setAttribute("aria-label",a()),r.setAttribute("aria-expanded","true"),u(!0),o(!0),p(),n.contains(e.activeElement)||Ft(n)[0]?.focus({preventScroll:!0}))}return n.addEventListener("keydown",m=>{let x=Ft(n),T=x.indexOf(e.activeElement),w=k=>{m.preventDefault(),x[(k+x.length)%x.length]?.focus()};m.key==="ArrowDown"?w(T+1):m.key==="ArrowUp"?w(T<0?-1:T-1):m.key==="Home"?w(0):m.key==="End"&&w(-1),(m.key===" "||m.key==="Enter")&&m.stopPropagation()}),r.addEventListener("keydown",m=>{m.key==="ArrowDown"&&(m.preventDefault(),m.stopPropagation(),h(),Ft(n)[0]?.focus())}),i.append(n),{el:n,get isOpen(){return s},get viaKeyboard(){return l},open:h,close:f,toggle:()=>s?f(!1):h(),reposition:p}}function Ho(e,i,r){let t=(i?.items??e.items??[]).map(n=>[n.value,n.label??j(r,n.labelKey??"",n.fallback??n.value),n.groupKey?j(r,n.groupKey,n.group??""):n.group,n.checked,n.disabled,n.disabled?j(r,n.descriptionKey??"",n.description??""):void 0]),a=i?.layouts?.previews,o=a instanceof Map?[...a.keys()]:Object.keys(a??{});return JSON.stringify([i?.value,t,i?.colour,i?.layouts&&[i.layouts.layouts,i.layouts.current,o],[..._a,"pptx.layoutGallery.empty","pptx.layoutGallery.current"].map(n=>j(r,n,""))])}function Xl(e,i){let{doc:r}=e,t=r.createElement("div");t.className="slot",t.dataset.ribbonControl=i.id;let a=Re(r,i,m=>i.caret?e.request(m):d.toggle());rt(r,a,i),t.append(a);let o=i.kind==="menu"?"menu":"dialog",n;if(i.caret){t.dataset.pptxChrome="split-button",i.large&&(t.dataset.splitSize="large"),a.dataset.pptxChrome??="split-main",n=Re(r,i,()=>d.toggle(),"caret"),n.dataset.pptxChrome="split-caret",i.large&&(n.dataset.size="caret"),n.append(ce(r,"home.slides.caret"));for(let[m,x]of Object.entries(i.caret.attrs??{}))n.setAttribute(m,x);t.append(n)}let s=n??a;s.setAttribute("aria-haspopup",o),s.setAttribute("aria-expanded","false");let l={controls:{}},p,c="",b=te(i),d=Yl(r,t,s,o,()=>s.title,m=>{m?f():(p?.(),p=void 0),e.popupChange(i.id,m)}),u=(m,x)=>{d.close(d.viaKeyboard);let T=i.id==="home.drawing.shapes",w=T?ya(String(m)):m;T&&xt(String(w)),e.request(x?{id:i.id,value:w,ref:x}:{id:i.id,value:w})};function f(){let m=l.controls[b];c=Ho(i,m,l),p?.(),p=void 0,i.kind==="colour"&&i.colour?Bl(r,d.el,i.colour,m?.colour,m?.value,l,(x,T)=>u(x,T)):i.kind==="layout"?(p=Gl(r,d.el,m?.layouts,l,e.artwork(),x=>u(x)),i.id==="home.slides.newSlide"&&Vl(r,d.el,l,()=>{d.close(d.viaKeyboard),e.request({id:"home.slides.slideTemplates"})})):Ul(r,d.el,m?.items??i.items??[],l,m?.value,x=>u(x),!!i.grid),d.reposition()}let h=[[b,a]];return n&&h.push([`${i.id}#caret`,n]),{node:t,anchor:t,buttons:h,sync(m){l=m;let x=m.controls[b];Oe(a,i,m,x,{hideSelf:!!n}),n?Oe(n,i,m,m.controls[`${i.id}#caret`],{caret:!0}):t.hidden=!!x?.hidden;let T=n?m.controls[`${i.id}#caret`]:x;T?.disabled||T?.hidden||x?.hidden?d.close():d.isOpen&&Ho(i,x,m)!==c&&f()}}}function Zl(e,i,r){let t=[],a=[],o;for(let n of i){let s=e.createElement("option");s.value=n.value;let l=n.label??j(r,n.labelKey??"",n.fallback??n.value);if(s.textContent=l,n.fontFamily&&(s.style.fontFamily=n.fontFamily,s.dataset.displayLabel=l),n.description&&(s.dataset.description=n.description),a.push(`${n.group??""}|${n.value}|${l}|${n.description??""}`),n.group===void 0){o=void 0,t.push(s);continue}o?.label!==n.group&&(o=e.createElement("optgroup"),o.label=n.group,t.push(o)),o.append(s)}return{nodes:t,signature:a.join(`
`)}}function Jl(e,i){let{doc:r}=e,t=r.createElement("pptx-ui-select");if(t.setAttribute("variant",i.select?.icon?"ribbon-icon":"ribbon-font"),t.dataset.ribbonControl=i.id,i.id==="home.paragraph.lineSpacing"&&t.setAttribute("commit-on-reselect",""),i.select?.picker&&(t.dataset.fontPicker=i.select.picker),i.select?.icon){let n=ce(r,i.id);n.setAttribute("slot","icon"),t.append(n)}let a=te(i),o="";return t.addEventListener("change",()=>{e.request({id:i.id,value:t.value})}),{node:t,anchor:t,buttons:[],sync(n){let s=n.controls[a],l=j(n,i.labelKey,i.fallback);t.getAttribute("aria-label")!==l&&(t.setAttribute("aria-label",l),t.requestUpdate?.());let p=s?.description??null;t.getAttribute("aria-description")!==p&&(p===null?t.removeAttribute("aria-description"):t.setAttribute("aria-description",p)),t.title=l,t.hidden=!!s?.hidden;let{nodes:c,signature:b}=Zl(r,s?.items??i.items??[],n);if(b!==o){o=b;for(let d of[...t.children])d.getAttribute("slot")!=="icon"&&d.remove();t.append(...c)}s?.value!==void 0&&t.getAttribute("value")!==String(s.value)&&(t.value=String(s.value)),t.disabled=!!s?.disabled}}}function Ql(e,i){let r=e.doc.createElement("input");r.type="number",r.className="num",r.dataset.ribbonControl=i.id,r.min=String(i.number?.min??0),r.max=String(i.number?.max??100),r.step=String(i.number?.step??1),r.addEventListener("keydown",a=>a.stopPropagation()),r.addEventListener("change",()=>{let a=r.valueAsNumber;Number.isFinite(a)&&e.request({id:i.id,value:Math.max(i.number?.min??0,a)})});let t=te(i);return{node:r,anchor:r,buttons:[],sync(a){let o=a.controls[t],n=j(a,i.labelKey,i.fallback);r.setAttribute("aria-label",n),r.title=n,r.disabled=!!o?.disabled,r.hidden=!!o?.hidden,typeof o?.value=="number"&&e.doc.activeElement!==r&&(r.value=String(o.value))}}}function ed(e,i){let r=te(i),t={controls:{}},a=!1,o=new AbortController,n=()=>{let p=t.controls[r]?.gallery?.descriptor?.noticeKey;return p?j(t,p,p):""},s=async()=>{let p=await ae(async()=>({...await de(),library:await _i()}),{host:l,title:j(t,i.labelKey,"Convert to SmartArt"),translate:c=>j(t,c,c),signal:o.signal});if(!(!p||!l.isConnected))return p.pickSmartArtLayout(l.parentElement??e.doc.body,p.library,(c,b)=>j(t,c,b),n())},l=Re(e.doc,i,()=>{if(a)return;a=!0,o=new AbortController,l.setAttribute("aria-expanded","true");let p=()=>{a=!1,l.setAttribute("aria-expanded","false")};s().then(c=>{c&&!l.disabled?e.request({id:i.id,value:c}):l.focus()}).finally(p)});return rt(e.doc,l,i),l.dataset.ribbonControl=i.id,l.setAttribute("aria-haspopup","dialog"),l.setAttribute("aria-expanded","false"),{node:l,anchor:l,buttons:[[r,l]],sync(p){t=p;let c=p.controls[r],b=!!c?.disabled||!!c?.gallery?.disabled||!!c?.gallery?.descriptor?.disabled;Oe(l,i,p,{...c,disabled:b}),b&&o.abort()}}}function bn(e,i,r){let t=e.doc.createElement("pptx-ui-ribbon-gallery");return t.setAttribute("mode","dropdown"),r?t.setAttribute("chevron-only",""):(t.setAttribute("icon",i.gallery?.icon??"palette"),t.setAttribute("data-ribbon-control",i.id)),t.addEventListener("gallery-pick",a=>{a.stopPropagation(),e.request({id:i.id,value:a.detail.itemId})}),t}function mn(e,i,r){let t=r.controls[te(i)],a=r.translate;e.translateLabel=(n,s)=>{let l=a?.(n)??n;return s?l.replace(/\{\{\s*(\w+)\s*\}\}/gu,(p,c)=>String(s[c]??"")):l};let o=t?.gallery?.descriptor;e.descriptor=o&&i.id==="home.drawing.quickStyles"?{...o,labelKey:i.labelKey,label:i.fallback}:o,e.disabled=!!t?.disabled||!!t?.gallery?.disabled}function td(e,i){let r=bn(e,i,!1);return{node:r,anchor:r,buttons:[],sync(t){mn(r,i,t),r.hidden=!!t.controls[te(i)]?.hidden}}}function id(e,i){let{doc:r}=e,t=r.createElement("div");t.className="slot",t.dataset.ribbonControl=i.id;let a=Re(r,i,e.request);rt(r,a,i);let o=bn(e,i,!0);t.append(a,o);let n=te(i);return{node:t,anchor:t,buttons:[[n,a]],sync(s){let l=s.controls[n];Oe(a,i,s,l,{hideSelf:!0}),t.hidden=!!l?.hidden,mn(o,i,s)}}}function rd(e,i){let r=Re(e.doc,i,e.request);rt(e.doc,r,i),i.part?r.dataset.part=i.part:r.dataset.ribbonControl=i.id;let t=te(i);return{node:r,anchor:r,buttons:[[t,r]],sync:a=>Oe(r,i,a,a.controls[t])}}function ad(e,i){switch(i.kind){case"select":return Jl(e,i);case"number":return Ql(e,i);case"dialog":return ed(e,i);case"gallery":return td(e,i);case"menu":case"colour":case"layout":return Xl(e,i);default:return i.gallery?id(e,i):rd(e,i)}}function od(e,i,r,t,a){let o=$a[i],n=e.createElement("div");n.className="home",o.group&&(n.dataset.grouped="");let s=new Map,l=new Map,p=[],c={doc:e,request:r,popupChange:t,artwork:a},b=o.clusters.map(h=>{let m=e.createElement("div");m.className=h.free?"free":"cluster",m.dataset.pptxChrome=h.chrome??"control-cluster",h.stack&&(m.dataset.stack="");for(let x of h.controls){let T=ad(c,x);p.push(T);for(let[w,k]of T.buttons)s.set(w,k);l.has(x.id)||l.set(x.id,T.anchor),m.append(T.node)}return m}),d=b;if(o.wrapper){let h=e.createElement("span");h.className="wrap",h.dataset.ribbonControl=o.wrapper.id,h.dataset.pptxChrome=o.wrapper.chrome??"control-wrapper",h.append(...b),l.set(o.wrapper.id,h),d=[h]}let u=o.group?e.createElement("div"):void 0,f=e.createElement("span");if(u){u.className="group",u.dataset.ribbonGroup=o.group?.id,u.dataset.pptxChrome="home-group",u.setAttribute("role","group");let h=e.createElement("div");h.className="row",o.group?.rowChrome&&(h.dataset.pptxChrome=o.group.rowChrome),h.append(...d),f.className="caption",f.dataset.pptxChrome="ribbon-group-label",u.append(h,f),n.append(u)}else n.append(...d);return{root:n,sync:h=>{if(u&&o.group){let m=j(h,o.group.captionKey,o.group.fallback);f.textContent=m,u.setAttribute("aria-label",m)}for(let m of p)m.sync(h)},buttons:s,anchor:h=>l.get(h)}}function W(e,i){let r=`pptx-ui-ribbon-home-${i}`;if(e.get(r))return;class t extends J{static styles=Z(_l);model={controls:{}};layoutArtwork;view=od(this.ownerDocument,i,o=>{if(za(i,this.model,o)){if(o.id==="home.addIns.addIns"){let n=Ee(this);n&&je(n,"myAddIns",s=>j(this.model,`pptx.addIns.${s}`,s),"powerpoint",j(this.model,"pptx.addIns.manifestLocale","en"));return}this.dispatchEvent(new CustomEvent("home-request",{detail:o,bubbles:!0,composed:!0}))}},(o,n)=>this.dispatchEvent(new CustomEvent("home-popup",{detail:{id:o,open:n},bubbles:!0,composed:!0})),()=>this.layoutArtwork);anchor(o){return this.view.anchor(o)}get state(){return this.model}set state(o){this.model=o,this.sync()}render(){return F`<slot></slot>`}connectedCallback(){super.connectedCallback(),$l(this.ownerDocument),this.sync()}sync(){this.contains(this.view.root)||this.append(this.view.root),this.view.sync(this.model)}}H(e,r,t)}var nd=e=>W(e,"clipboard"),sd=e=>W(e,"font"),ld=e=>W(e,"paragraph"),dd=e=>W(e,"editing"),pd=e=>W(e,"add-ins"),cd=e=>W(e,"slides"),ud=e=>W(e,"drawing"),hd=e=>W(e,"arrange-align"),bd=e=>W(e,"arrange-flip"),md=e=>W(e,"arrange-order"),fd=e=>W(e,"arrange-edit"),gd=e=>W(e,"font-picker"),xd=e=>W(e,"arrange-painter"),vd=e=>W(e,"arrange-shape"),wd=e=>W(e,"picture-size"),yd=e=>W(e,"chart-selection"),Ed=`
:host { display:inline-flex; align-items:stretch; flex:none; color:var(--pptx-foreground,#f8fafc); font:inherit; }
[hidden] { display:none !important; }
:host[hidden] { display:none !important; }
.stack { display:flex; flex-direction:column; justify-content:flex-start; gap:2px; }
.trigger,.list button { font:inherit; color:inherit; box-sizing:border-box; }
.trigger { display:inline-flex; align-items:center; justify-content:flex-start; gap:6px; min-height:24px; min-width:0; padding:0 6px; border:0; border-radius:4px; background:transparent; cursor:pointer; font-size:12px; line-height:16px; }
.trigger:hover:not(:disabled),.list button:hover { background:var(--pptx-accent,#33334d); }
.trigger:active:not(:disabled) { background:color-mix(in srgb,var(--pptx-accent,#33334d) 70%,var(--pptx-primary,#6366f1)); }
.trigger:disabled,.list button:disabled { opacity:.35; cursor:not-allowed; }
.trigger:focus-visible,.list button:focus-visible { outline:2px solid var(--pptx-ring,#6366f1); outline-offset:2px; }
svg { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
.trigger svg:first-child { color:var(--pptx-primary,#6366f1); }
.trigger svg:last-child { width:10px; height:10px; margin-inline-start:auto; }
/* Office large command: a 32px glyph over the label with the chevron beneath. */
.trigger.large { flex-direction:column; align-items:center; justify-content:flex-start; gap:2px; min-width:48px; max-width:80px; height:66px; padding:3px 4px; text-align:center; line-height:15px; }
.trigger.large svg:first-child { width:32px; height:32px; stroke-width:1.4; }
.trigger.large svg:last-child { width:8px; height:8px; margin:0; stroke-width:1.8; }
.menu { position:relative; display:inline-flex; }
/* Keep the direct recording button on the same baselines as the Video and Audio menus. */
pptx-ui-ribbon-group[data-ribbon-group="insert.media"]:not([data-scale]) .trigger.large { padding-block-start:var(--office-space-0,2px); }
pptx-ui-ribbon-group[data-ribbon-group="insert.media"][data-scale="icons"] pptx-ui-ribbon-command::part(button) { min-height:var(--office-control-height,24px); height:var(--office-control-height,24px); padding-inline:6px; }
 /* Office split button: the face runs the default command, the chevron below opens the menu. */
.menu.split { flex-direction:column; align-items:stretch; }
.primary { display:flex; flex-direction:column; align-items:center; justify-content:flex-start; gap:2px; box-sizing:border-box; min-width:48px; max-width:80px; height:50px; padding:3px 4px 0; border:0; border-radius:4px 4px 0 0; background:transparent; color:inherit; font:inherit; font-size:12px; line-height:15px; text-align:center; cursor:pointer; }
.primary svg { width:32px; height:32px; flex:none; fill:none; stroke:var(--pptx-primary,#6366f1); stroke-width:1.4; stroke-linecap:round; stroke-linejoin:round; }
.primary:hover:not(:disabled) { background:var(--pptx-accent,#33334d); }
.primary:disabled { opacity:.35; cursor:not-allowed; }
.primary:focus-visible { outline:2px solid var(--pptx-ring,#6366f1); outline-offset:2px; }
.trigger.caret { justify-content:center; width:100%; min-height:0; height:16px; padding:0; border-radius:0 0 4px 4px; }
.trigger.caret svg:first-child { width:8px; height:8px; margin:0; color:inherit; stroke-width:1.8; }
/* Narrow window (Office scaling): a group steps small with labels, then small icons only. */
pptx-ui-ribbon-group[data-scale] .trigger.large { flex-direction:row; align-items:center; justify-content:flex-start; gap:6px; min-width:0; max-width:none; height:24px; padding:0 6px; }
pptx-ui-ribbon-group[data-scale] .trigger.large svg:first-child { width:16px; height:16px; stroke-width:1.5; }
pptx-ui-ribbon-group[data-scale] .trigger.large svg:last-child { width:10px; height:10px; margin-inline-start:auto; }
pptx-ui-ribbon-group[data-scale] .menu.split { flex-direction:row; align-items:center; }
pptx-ui-ribbon-group[data-scale] .primary { flex-direction:row; align-items:center; justify-content:flex-start; gap:6px; min-width:0; max-width:none; height:24px; padding:0 6px; border-radius:4px; }
pptx-ui-ribbon-group[data-scale] .primary svg { width:16px; height:16px; stroke-width:1.5; }
pptx-ui-ribbon-group[data-scale] .trigger.caret { width:18px; height:24px; border-radius:4px; }
pptx-ui-ribbon-group[data-scale="icons"] .label { display:none; }
pptx-ui-ribbon-group[data-scale="icons"] .trigger.large svg:last-child { margin-inline-start:0; }
${tn}
.list .heading { padding:4px 12px 2px; font-size:11px; opacity:.7; }
.list.grid .heading { grid-column:1 / -1; padding:2px 2px 0; }
.list button[aria-current] { font-weight:600; background:var(--pptx-accent,#33334d); }
.list { position:fixed; z-index:1200; display:flex; flex-direction:column; min-width:170px; max-width:calc(100vw - 16px); max-height:65vh; overflow:auto; padding:4px 0; background:var(--pptx-popover,#111827); border:1px solid var(--pptx-border,#374151); border-radius:var(--_office-look-menu-radius,6px); box-shadow:var(--_office-look-menu-shadow,0 8px 24px #0005); }
.list[hidden] { display:none; }
.list button { display:flex; align-items:center; gap:8px; width:100%; min-height:28px; padding:4px 12px; border:0; background:transparent; font-size:12px; text-align:left; cursor:pointer; }
.list svg { width:16px; height:16px; }
.list.grid { display:grid; grid-template-columns:repeat(8,32px); gap:2px; min-width:0; padding:6px; }
.list.grid button { width:32px; min-height:32px; height:32px; padding:0; justify-content:center; border-radius:4px; }
.list.grid svg { width:18px; height:18px; }
@media (max-width:767px) {
	:host { flex-wrap:wrap; max-width:100%; }
}
@media (pointer:coarse),(max-width:900px) {
	.list button { min-height:44px; }
	.list.grid { grid-template-columns:repeat(6,44px); }
	.list.grid button { width:44px; height:44px; }
	.trigger { min-height:44px; min-width:44px; }
	.trigger.caret { min-height:24px; height:24px; }
}
@media (forced-colors:active) {
	.list { border-color:ButtonText; }
	.list button[aria-current] { forced-color-adjust:none; background:Highlight; color:HighlightText; }
	.trigger svg:first-child { color:ButtonText; }
	.trigger:focus-visible,.list button:focus-visible { outline-color:Highlight; }
	.trigger:disabled,.primary:disabled { color:GrayText; opacity:1; }
	.primary svg { stroke:ButtonText; }
}
`;function kd(e){xe(e,"pptx-ui-insert-styles","pptx-ui-ribbon-insert",Ed)}var Fo={textBox:{control:"insert.text.textBox",hint:["pptx.insert.drawTextBoxHint","Drag on the slide to draw a text box. Press Esc to cancel."]},table:{control:"insert.tables.table",hint:["pptx.insert.drawTableHint","Drag on the slide to draw a table. Press Esc to cancel."]}};function jo(e,i){return e==="textBox"?i?.insertTextBox:i&&(r=>i.insert(La(r)))}function Sd(e,i){let r=e.ownerDocument,t;function a(){t?.cancel(),t=void 0}function o(n="textBox"){a();let s=i(),l=s.getGraphicTarget?.(),p=l?.slides[l.slideIndex],c=e.closest("[data-pptx-editor-chrome]")?.querySelector($i);if(!s.editable||!jo(n,l)||!l||!p||!c)return;let{width:b,height:d}=l.canvasSize;if(!(b>0&&d>0))return;let u=r.createElement("div");n==="table"?u.dataset.pptxDrawTable="":u.dataset.pptxDrawTextBox="",u.style.cssText="position:absolute;inset:0;z-index:10000;cursor:crosshair;touch-action:none;user-select:none;pointer-events:auto";let f=r.createElement("span");f.setAttribute("role","status"),f.style.cssText="position:absolute;top:12px;left:50%;transform:translateX(-50%);padding:6px 12px;border-radius:4px;background:var(--pptx-popover,#fff);color:var(--pptx-popover-foreground,#222);box-shadow:0 1px 6px #0003;font:14px/1.4 system-ui;text-align:center;pointer-events:none";let h=r.createElement("div");h.style.cssText="position:absolute;box-sizing:border-box;border:2px dashed var(--pptx-primary,#b7472a);background:color-mix(in srgb,var(--pptx-primary,#b7472a) 8%,transparent);pointer-events:none",h.hidden=!0,u.append(f,h),c.append(u),f.textContent=oe(s,Fo[n].hint);let m=new AbortController,{signal:x}=m,T=()=>{let v=i(),L=v.editable?v.getGraphicTarget?.():void 0;return u.isConnected&&L?.slides[L.slideIndex]===p&&L.canvasSize.width===b&&L.canvasSize.height===d?jo(n,L):void 0};t={current:()=>!!T(),cancel(){m.abort(),u.remove()}};let w=v=>Ba(u,v.clientX,v.clientY,b,d),k,I=v=>n==="textBox"&&!!k&&Math.hypot(v.clientX-k.clientX,v.clientY-k.clientY)<3;function $(v){if(!(!k||k.id!==v.pointerId))return v.stopPropagation(),Di({width:b,height:d},k.start,w(v),I(v))}function E(v){let L=u.getBoundingClientRect(),P=[v.width/b*L.width,v.height/d*L.height];return n==="table"&&Math.min(...P)<Pa}u.addEventListener("pointerdown",v=>{v.stopPropagation(),v.preventDefault(),!(v.button!==0||k)&&(k={id:v.pointerId,start:w(v),clientX:v.clientX,clientY:v.clientY},u.setPointerCapture?.(v.pointerId),f.hidden=!0)},{signal:x}),u.addEventListener("pointermove",v=>{let L=$(v);L&&(h.hidden=!1,h.style.left=L.x/b*100+"%",h.style.top=L.y/d*100+"%",h.style.width=L.width/b*100+"%",h.style.height=L.height/d*100+"%")},{signal:x}),u.addEventListener("pointerup",v=>{let L=$(v);if(!L)return;let P=E(L)?void 0:T();a(),P?.(L)},{signal:x});for(let v of["pointercancel","lostpointercapture"])u.addEventListener(v,L=>{k?.id===L.pointerId&&a()},{signal:x});r.addEventListener("pointerdown",v=>{v.composedPath().includes(u)||a()},{capture:!0,signal:x}),r.addEventListener("keydown",v=>{v.key==="Escape"?(v.preventDefault(),v.stopImmediatePropagation(),a(),e.querySelector(`[data-ribbon-control="${Fo[n].control}"] .trigger`)?.focus()):v.key==="Tab"&&a()},{capture:!0,signal:x}),r.defaultView?.addEventListener("blur",a,{signal:x})}return{start:o,cancel:a,sync(){t&&!t.current()&&a()}}}var Go="recent:",Vo="__slideTemplates__",qo="__chartDialog__",Ad={freeformShape:"penTool",curve:"spline"},Cd={freeformShape:"Freeform: Shape",curve:"Curve"},Td={freeformShape:["pptx.insert.freeformShapeTip","Draw a custom shape with straight segments or freehand lines."],curve:["pptx.insert.curveTip","Draw a smooth curve by placing points on the slide."]},jt=["pptx.insert.unavailable","Not available in this viewer yet."],Pd=["pptx.insert.needsSelection","Select an object first."];function Ld(e,i){let r=new Map,t=(g,...y)=>{let C=e.createElement("pptx-ui-ribbon-group");return C.dataset.ribbonGroup=g,C.append(...y),r.set(g,C),C},a=(...g)=>{let y=e.createElement("div");return y.className="stack",y.append(...g),y},o=(g,y,C,N)=>{let M=e.createElement("pptx-ui-ribbon-command");return N&&(M.dataset.ribbonControl=N),N==="insert.symbols.symbol"&&M.addEventListener("pointerdown",S=>qe(S,e)),M.setAttribute("icon",g),M.toggleAttribute("compact",y),M.addEventListener("command-request",S=>S.stopPropagation()),M.addEventListener("click",()=>{M.hasAttribute("disabled")||C()}),M},n=(g,y)=>{i(g),setTimeout(()=>i(y),50)},s=[],l=[],p=new Map,c=new Map;for(let g of Ue)for(let y of g.items.flat())c.set(y.control,g.id);let b=g=>p.get(c.get(g.control)??"")??"large",d=(g,y)=>{g.toggleAttribute("compact",!y.large||b(y)!=="large"),g.toggleAttribute("icon-only",b(y)==="icons"&&c.get(y.control)!=="insert.addIns")},u=(g,y,C)=>{let N=[y(g.label),y(g.tip)];return C==="unsupported"?N.push(y(jt)):C==="selection"?N.push(y(Pd)):C==="existingCameo"&&N.push(y(["pptx.cameo.existing","This slide already has a Cameo."])),N.join(`
`)},f=(g,y,C)=>{s.push(y),l.push({spec:g,el:y.el,sync:C})},h=g=>{let y=()=>{},C=Te(e,g.control,"shapes",N=>{let M=Pr(N.replace(Go,""));if(!M)return;let S=M.action;if(S.kind==="shape")n({kind:"shapeType",value:S.value},{kind:"shape",value:S.value});else if(S.kind==="actionButton")i({kind:"actionButton",value:S.value});else if(S.kind==="freeform")i({kind:"freeform",value:S.value});else return;xt(M.id),y()},{large:!0,grid:!0});return f(g,C,(N,M)=>{y=()=>{let S=[];for(let O of Lr()){let _=M([O.headingKey,O.heading]);for(let B of O.items){let G=M([B.labelKey,B.fallback]),le=B.action.kind==="unsupported";S.push({id:O.id==="recent"?`${Go}${B.id}`:B.id,label:G,glyph:B.path,viewBox:gt,section:_,...le?{disabled:!0,title:`${G}
${M(jt)}`}:{}})}}C.sync({label:M(g.label),title:u(g,M,null),items:S,disabled:!N.editable,menuLabel:M(["pptx.insert.shapeType","Shape type"])})},y()}),C.el},m=g=>{let y=Te(e,g.control,"chart",C=>C===qo?i({kind:"chartDialog"}):n({kind:"chartType",value:C},{kind:"chart",value:C}),{large:!0});return f(g,y,(C,N)=>{y.sync({label:N(g.label),title:u(g,N,null),items:[...bt.map(M=>({id:M.id,label:N([M.labelKey,M.label]),glyph:ro.chart,viewBox:"0 0 20 20"})),...C.chartDialogAvailable?[{id:qo,label:N(["pptx.ribbon.insertChartDialog","Insert Chart..."])}]:[]],disabled:!C.editable,menuLabel:N(["pptx.ribbon.chartType","Chart type"])})}),y.el},x=g=>{let y=Te(e,g.control,"action",C=>i({kind:"actionButton",value:C}),{large:!0});return f(g,y,(C,N)=>{let M=N(["pptx.ribbon.insertActionButton","Insert action button"]);y.sync({label:N(g.label),title:u(g,N,null),items:ma.map(S=>({id:S.shapeType,label:N([ba(S.shapeType),S.label]),glyph:S.iconPath})),disabled:!C.editable,menuLabel:M})}),y.el},T=g=>{let y=Te(e,g.control,g.icon,C=>i(C===Vo?{kind:"slideTemplates"}:{kind:"newSlide",value:C}),{large:!0,split:{primary:()=>i({kind:"newSlide",value:null})}});return f(g,y,(C,N)=>{let M=ue(C,g),S=C.layouts??[];y.sync({label:N(g.label),title:u(g,N,M.reason),menuTitle:`${N(g.label)}: ${N(["pptx.ribbon.groupLayouts","Layouts"])}`,items:[...S.map(O=>({id:O.path,label:O.name,section:N(["pptx.ribbon.groupLayouts","Layouts"]),current:O.path===C.currentLayoutPath})),...C.slideTemplatesAvailable?[{id:Vo,label:N(["pptx.home.slideTemplatesMenu","Slide Templates..."])}]:[]],disabled:M.disabled||S.length===0&&C.slideTemplatesAvailable!==!0,primaryDisabled:M.disabled||!pe(C,{kind:"newSlide",value:null}),menuLabel:N(["pptx.ribbon.groupLayouts","Layouts"])})}),y.el},w=g=>{let y=g.menu??[],C,N=g.picker==="table"?rn(e,(M,S)=>{C.close(),i({kind:"table",rows:M,columns:S})}):void 0;return C=Te(e,g.control,g.icon,M=>{let S=y.find(O=>O.id===M);S?.intent&&i(S.intent)},{large:g.large,...N?{header:N.el}:{},...g.split&&g.intent?{split:{primary:()=>i(g.intent)}}:{}}),f(g,C,(M,S)=>{let O=ue(M,g);N&&(N.disabled=!M.editable,N.sync({heading:S(["pptx.insert.tablePicker","Insert Table"]),size:(B,G)=>S(["pptx.insert.tableSize","{{columns}}x{{rows}} Table"]).replace("{{columns}}",String(B)).replace("{{rows}}",String(G))}));let _=y.map(B=>{let G=Ka(M,B);return{id:B.id,label:S(B.label),disabled:!G,...B.intent?{}:{title:S(jt)}}});C.sync({label:S(g.label),title:u(g,S,O.reason),menuTitle:`${S(g.label)}: ${S(["pptx.insert.options","Options"])}`,items:_,disabled:O.disabled,menuLabel:g.split?S(["pptx.insert.options","Options"]):S(g.label)})}),C.el},k=g=>{let y=o(g.icon,!g.large,()=>g.intent&&i(g.intent),g.control);return l.push({spec:g,el:y,sync(C,N){let M=ue(C,g);y.setAttribute("label",N(g.label)),y.setAttribute("title",u(g,N,M.reason)),y.toggleAttribute("disabled",M.disabled),y.hidden=M.hidden,d(y,g)}}),y},I=g=>{switch(g.special){case"shapes":return h(g);case"chart":return m(g);case"action":return x(g);case"layouts":return T(g);default:return g.menu?w(g):k(g)}},$=null,E=Cr.map(g=>{let y=o(Ad[g],!0,()=>i({kind:"freeform",value:$===g?null:g}));return y.dataset.pptxDrawingTool=g,{tool:g,el:y}}),v=a(...E.map(({el:g})=>g)),L=new Map,P=new Map,D=new Map,A=g=>{let y=r.get(g),C=p.get(g)??"large",N=L.get(g);for(let[_,B]of P)N.includes(_)&&_.replaceChildren(...B);if(C==="large"){y.replaceChildren(...N);return}let M=[],S=[],O=()=>{for(let _=0;_<S.length;_+=3)M.push(a(...S.slice(_,_+3)));S=[]};for(let _ of N)_===v?(O(),M.push(_)):P.has(_)?S.push(...P.get(_).filter(B=>!B.hidden)):_.hidden||S.push(_);O(),y.replaceChildren(...M)},R=g=>{let y=r.get(g),C=pt(e),N=y&&C instanceof HTMLElement&&Ni(y,C)?C:void 0;A(g),N?.isConnected&&pt(e)!==N&&N.focus({preventScroll:!0})};return{root:Ue.map(g=>{let y=[];for(let M of g.items)if(Array.isArray(M)){let S=a(...M.map(I));P.set(S,[...S.children]),y.push(S)}else{let S=M;y.push(I(S)),S.special==="shapes"&&y.push(v)}let C=t(g.id,...y);L.set(g.id,y);let N=qa[g.id];return g.items.flat().length>1&&(C.dataset.ribbonScalable=""),C.dataset.ribbonPriority=String(N?.priority??0),N?.lowValue&&(C.dataset.ribbonCollapseFirst=""),C.setRibbonScale=M=>{p.set(g.id,M);for(let S of l)c.get(S.spec.control)===g.id&&!S.el.matches(".menu")&&d(S.el,S.spec);for(let{el:S}of g.id==="insert.illustrations"?E:[])S.removeAttribute("icon-only");R(g.id)},C}),sync:g=>{let y=M=>oe(g,M);$=g.activeFreeformTool??null;let C=!g.editable;for(let[M,S]of r)S.setAttribute("label",y(Ha[M]));for(let M of l)M.sync(g,y),M.el.hidden=ue(g,M.spec).hidden;for(let[M,S]of p){let O=L.get(M).flatMap(_=>[_,...P.get(_)??[]]).map(_=>_.hidden?"h":"v").join("");S!=="large"&&D.get(M)!==O&&R(M),D.set(M,O)}let N=g.freeformTools??[];v.hidden=N.length===0;for(let{tool:M,el:S}of E){let O=y([Tr[M],Cd[M]]);S.setAttribute("label",O),S.setAttribute("title",`${O}
${y(Td[M])}`),S.hidden=!N.includes(M),S.setAttribute("pressed",String($===M)),S.toggleAttribute("active",$===M),S.toggleAttribute("disabled",C)}},menus:s}}function Id(e){if(e.get("pptx-ui-ribbon-insert"))return;class i extends HTMLElement{model={editable:!1,hasSelection:!1,shapeType:"rect",chartKind:"column"};drawing=Sd(this,()=>this.model);insertGraphic=an(this,()=>this.model);view=Ld(this.ownerDocument,t=>{if(pe(this.model,t)){if(t.kind==="drawTextBox"||t.kind==="drawTable"){this.drawing.start(t.kind==="drawTable"?"table":"textBox");return}if(t.kind==="addIns"){let a=Ee(this);if(!a)return;this.closeMenus(),je(a,t.value,o=>oe(this.model,[`pptx.addIns.${o}`,o]),"powerpoint",(o=>oe(this.model,o))(["pptx.addIns.manifestLocale","en"]));return}if(t.kind==="graphic"||t.kind==="zoom"||t.kind==="workflow"){this.insertGraphic(t);return}this.dispatchEvent(new CustomEvent("insert-request",{detail:t,bubbles:!0,composed:!0}))}queueMicrotask(()=>this.view.sync(this.model))});outside=t=>{this.contains(t.target)||this.closeMenus()};escape=t=>{let a=this.view.menus.find(o=>o.isOpen());t.key==="Escape"&&a&&(t.preventDefault(),t.stopPropagation(),a.close(),a.trigger.focus())};position=()=>this.view.menus.forEach(t=>t.place());get state(){return this.model}set state(t){this.model=t,this.drawing.sync(),this.render()}connectedCallback(){kd(this.ownerDocument),this.render(),this.ownerDocument.addEventListener("pointerdown",this.outside),this.ownerDocument.addEventListener("keydown",this.escape,!0),this.ownerDocument.defaultView?.addEventListener("resize",this.position),this.ownerDocument.addEventListener("scroll",this.position,!0)}disconnectedCallback(){this.drawing.cancel(),this.closeMenus(),queueMicrotask(()=>{this.isConnected||this.querySelector("office-ui-dialog[open]")?.close()}),this.ownerDocument.removeEventListener("pointerdown",this.outside),this.ownerDocument.removeEventListener("keydown",this.escape,!0),this.ownerDocument.defaultView?.removeEventListener("resize",this.position),this.ownerDocument.removeEventListener("scroll",this.position,!0)}focusControl(t){let a=this.querySelector(`[data-ribbon-control="${t}"]`);(a?.shadowRoot??a)?.querySelector("button")?.focus()}closeMenus(){this.view.menus.forEach(t=>t.close())}render(){this.view.root.forEach((t,a)=>{this.children[a]!==t&&this.insertBefore(t,this.children[a]??null)}),this.view.sync(this.model)}}H(e,"pptx-ui-ribbon-insert",i)}var Md=`:host {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.375rem;
	grid-column: 1 / -1;
}

button {
	min-height: 2rem;
	max-width: 100%;
	padding: 0.25rem 0.5rem;
	color: inherit;
	font: inherit;
	border: 1px solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-surface);
}

button:not(:disabled):hover {
	background: var(--office-selected);
}

button:disabled {
	opacity: 0.5;
}

[role='status'] {
	width: 100%;
}

:host([hidden]) {
	display: none;
}
`,Rd=class extends J{static styles=Z(Md);static properties={state:{attribute:!1,noAccessor:!0},selectedSection:{state:!0},busy:{state:!0},failed:{state:!0}};model={element:void 0,translate:e=>e};constructor(){super(),this.selectedSection="",this.busy=!1,this.failed=!1}get state(){return this.model}set state(e){let i=this.model;this.model=e,i.element?.id!==e.element?.id&&(this.selectedSection="",this.failed=!1),this.requestUpdate("state",i)}get zoom(){let e=this.model.element;return e?.type==="zoom"?e:void 0}pickCover(){this.renderRoot.querySelector("input")?.click()}async changeCover(e,i){let r=e.currentTarget,t=r.files?.[0],a=this.zoom?.id;if(r.value="",!(!t||!a||this.busy||this.model.disabled)){this.busy=!0,this.failed=!1;try{let o=await Ki(this.ownerDocument,t);this.isConnected&&this.zoom?.id===a&&this.commit(i,o)}catch{this.isConnected&&this.zoom?.id===a&&(this.failed=!0)}finally{this.busy=!1}}}commit(e,i){let r=this.zoom;if(!r||this.model.disabled)return;let t={zoomImageType:i===void 0?"preview":"cover",imageData:i,imagePath:void 0};if(r.zoomType!=="summary"){this.fire("zoom-cover-patch",t);return}r.summaryTargets?.some(a=>a.sectionId===e)&&this.fire("zoom-cover-patch",{summaryTargets:r.summaryTargets.map(a=>a.sectionId===e?{...a,...t}:a)})}render(){let e=this.zoom;if(this.toggleAttribute("hidden",!e),!e)return X;let i=this.model.translate,r=e.zoomType==="summary",t=r?e.summaryTargets??[]:[],a=t.find(({sectionId:l})=>l===this.selectedSection)??t[0],o=a?.sectionId??"",n=r?a:e,s=this.busy||this.model.disabled===!0;return F`
			${r?F`<pptx-ui-select
							aria-label=${i("pptx.zoom.summaryZoom")}
							.value=${o}
							.disabled=${s}
							@change=${l=>{this.selectedSection=l.currentTarget.value}}
							>${t.map(({sectionId:l,title:p,targetSlideIndex:c})=>F`<option value=${l}>${p||`#${c+1}`}</option>`)}</pptx-ui-select
						>`:X}
			<button type="button" ?disabled=${s||!n} @click=${this.pickCover}
				>${i("pptx.graphic.zoomChangeCover")}</button
			>
			<button
				type="button"
				?disabled=${s||n?.zoomImageType!=="cover"}
				@click=${()=>this.commit(o)}
				>${i("pptx.graphic.zoomResetCover")}</button
			>
			<input
				type="file"
				accept=${qi}
				hidden
				@change=${l=>{this.changeCover(l,o)}}
			/>
			${this.failed?F`<span role="status">${i("pptx.graphic.zoomCoverFailed")}</span>`:X}
		`}};function Od(e){e.get("pptx-ui-zoom-cover")||(_t(e),H(e,"pptx-ui-zoom-cover",Rd))}var Nd=`:host {
	position: absolute;
	inset: 0;
	pointer-events: none;
}

video {
	display: block;
	width: 100%;
	height: 100%;
	object-fit: cover;
}

video[hidden] {
	display: none;
}

button {
	position: absolute;
	top: 50%;
	left: 50%;
	transform: translate(-50%, -50%);
	border: 1px solid var(--office-border);
	border-radius: 4px;
	background: var(--office-background);
	color: var(--office-foreground);
	padding: 3px 6px;
	pointer-events: auto;
}

.camera-icon {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}

button[aria-pressed='true'] {
	top: auto;
	bottom: 8%;
	transform: translateX(-50%);
	border-color: var(--office-selected);
}

[role='status'] {
	position: absolute;
	bottom: 12%;
	inset-inline: 0;
	text-align: center;
	color: var(--office-foreground);
	background: var(--office-background);
}

@media (forced-colors: active) {
	button[aria-pressed='true'] {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
	button:focus-visible {
		outline: 2px solid Highlight;
		outline-offset: 2px;
	}
}
`,Dd=class extends J{static styles=Z(Nd);static properties={active:{state:!0},pending:{state:!0},unavailable:{state:!0},cameraLabel:{type:String,attribute:"camera-label"},unavailableLabel:{type:String,attribute:"unavailable-label"}};#e=0;#t;disconnectedCallback(){this.#r(),super.disconnectedCallback()}render(){return F`
			<video ?hidden=${!this.active} muted playsinline autoplay aria-hidden="true"></video>
			<button
				type="button"
				aria-label=${this.cameraLabel??"Cameo"}
				aria-pressed=${!!this.active}
				?disabled=${this.pending}
				@pointerdown=${e=>e.stopPropagation()}
				@keydown=${this.#i}
				@click=${this.#o}
			>
				<svg class="camera-icon" viewBox="0 0 20 20" aria-hidden="true">
					<path d=${se.camera}></path>
				</svg>
			</button>
			${this.unavailable?F`<span role="status">${this.unavailableLabel??"Camera unavailable"}</span>`:""}
		`}#i=e=>{(e.key===" "||e.key==="Enter")&&e.stopPropagation()};#o=async e=>{if(e.stopPropagation(),this.active){this.#r();return}if(this.pending)return;this.unavailable=!1,this.pending=!0;let i=++this.#e;try{let r=await this.ownerDocument.defaultView?.navigator.mediaDevices?.getUserMedia({video:!0,audio:!1});if(!r)throw new Error("Camera unavailable");let t=this.renderRoot.querySelector("video");if(i!==this.#e||!this.isConnected||!t){for(let a of r.getTracks())a.stop();return}this.#t=r,t.srcObject=r,this.active=!0}catch{i===this.#e&&(this.#r(),this.unavailable=!0)}finally{i===this.#e&&(this.pending=!1)}};#r(){this.#e++;for(let i of this.#t?.getTracks()??[])i.stop();this.#t=void 0;let e=this.renderRoot?.querySelector("video");e&&(e.srcObject=null),this.active=!1,this.pending=!1}};function $d(e){ze(e,"pptx-ui-cameo-preview",()=>Dd)}var _d='[data-ribbon-control="review.proofing.thesaurus"], [data-ribbon-control="review.language.translate"]',Ko="review.ink.hideInk";function fn(e){if(e.get("pptx-ui-ribbon-section"))return;zt(e),Ce(e),yr(e);let i=e.get("office-ui-ribbon-section");class r extends i{static groupTag="pptx-ui-ribbon-group";static commandTag="pptx-ui-ribbon-command";static groupIdAttribute="data-ribbon-group";static commandIdAttribute="data-ribbon-control";#e=null;#t=()=>{let a=this.querySelector(`[data-ribbon-control="${Ko}"]`);if(!a)return;let o=dt(this);a.toggleAttribute("active",o),a.setAttribute("pressed",String(o))};constructor(){super(),this.addEventListener("pointerdown",a=>{a.target instanceof Element&&a.target.closest(_d)&&qe(a,this.ownerDocument)}),this.addEventListener("command-request",a=>{a.detail.id===Ko&&(a.stopImmediatePropagation(),Si(this,!dt(this)))})}get groups(){return super.groups}set groups(a){super.groups=a,this.#t()}connectedCallback(){super.connectedCallback(),this.#e=ki(this),this.#e?.addEventListener(lt,this.#t),this.#t()}disconnectedCallback(){super.disconnectedCallback(),this.#e?.removeEventListener(lt,this.#t),this.#e=null}}H(e,"pptx-ui-ribbon-section",r)}function zd(e){if(e.get("pptx-ui-ribbon-add-in"))return;fn(e);class i extends HTMLElement{#e=null;#t=null;get tab(){return this.#e}set tab(t){this.#e=t??null,this.#o()}connectedCallback(){this.style.display="contents",this.addEventListener("command-request",this.#i),this.#o()}disconnectedCallback(){this.removeEventListener("command-request",this.#i)}#i=t=>{t.stopPropagation();let a=t.detail?.id;this.#e&&typeof a=="string"&&Na(this,this.#e,a)};#o(){this.isConnected&&(this.#t||(this.#t=this.ownerDocument.createElement("pptx-ui-ribbon-section"),this.append(this.#t)),this.#e?this.dataset.ribbonAddIn=this.#e.id:delete this.dataset.ribbonAddIn,this.#t.groups=this.#e?Oa(this.#e):[])}}H(e,"pptx-ui-ribbon-add-in",i)}var Bd=`
:host { display:inline-flex; align-items:stretch; flex:none; color:var(--pptx-foreground,#f8fafc); font:inherit; }
.stack { display:flex; flex-direction:column; justify-content:flex-start; gap:4px; }
.gallery { display:flex; align-items:stretch; box-sizing:border-box; height:62px; border:1px solid color-mix(in srgb,var(--pptx-border,#374151) 70%,transparent); border-radius:3px; background:color-mix(in srgb,var(--pptx-muted,#2a2a3d) 30%,transparent); }
/* Whole tiles only: eight 58px presets, the rest behind More. */
.strip { display:flex; flex:none; width:min(calc(58px * 8), var(--office-ribbon-strip-max, 100vw)); min-width:0; overflow-x:auto; scrollbar-width:none; scroll-snap-type:x proximity; }
.strip::-webkit-scrollbar { display:none; }
.more { flex:none; width:16px; padding:0; border:0; border-inline-start:1px solid color-mix(in srgb,var(--pptx-border,#374151) 70%,transparent); background:transparent; color:inherit; cursor:pointer; }
.more:hover { background:var(--pptx-accent,#33334d); }
.more-icon { width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; transform:rotate(-90deg); }
.field { display:flex; align-items:center; gap:6px; font-size:11px; color:var(--pptx-muted-foreground,#94a3b8); white-space:nowrap; }
.caption { font-size:10px; font-weight:600; color:var(--pptx-foreground,#f8fafc); }
button,input { font:inherit; font-size:11px; color:inherit; box-sizing:border-box; }
.sound-preview,input[type=number],input[type=text] { border:1px solid var(--pptx-border,#374151); border-radius:4px; background:var(--pptx-muted,#1f2937); }
.preset { display:inline-flex; flex-direction:column; align-items:center; justify-content:flex-start; gap:3px; flex:none; width:58px; height:58px; padding:4px 2px 0; border:1px solid transparent; border-radius:2px; background:transparent; font-size:10px; line-height:12px; text-align:center; cursor:pointer; color:var(--pptx-foreground,#f8fafc); scroll-snap-align:start; }
.preset .name { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.tile-icon { width:36px; height:24px; flex:none; fill:none; stroke:var(--pptx-primary,#6366f1); stroke-width:1.4; stroke-linecap:round; stroke-linejoin:round; }
.preset:hover:not(:disabled) { border-color:var(--pptx-border,#374151); background:var(--pptx-accent,#374151); }
.sound-preview:hover:not(:disabled) { background:var(--pptx-accent,#374151); }
.preset[aria-pressed=true] { border-color:var(--pptx-primary,#6366f1); background:color-mix(in srgb,var(--pptx-primary,#6366f1) 15%,transparent); color:var(--pptx-primary,#6366f1); }
.sound-preview { display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px; padding:0; cursor:pointer; }
.sound-preview svg { width:12px; height:12px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
pptx-ui-select { width:104px; font-size:11px; }
input[type=number] { width:64px; height:26px; padding:0 4px; text-align:center; }
input[type=text] { width:72px; height:22px; padding:0 4px; text-align:center; }
.check { cursor:pointer; }
.sound-file { display:none; }
input[type=number]::-webkit-inner-spin-button { opacity:1; }
button:disabled,input:disabled { opacity:.4; cursor:default; }
button:focus-visible,input:focus-visible { outline:2px solid var(--pptx-ring,#818cf8); outline-offset:2px; }
.preset:focus-visible,.more:focus-visible { outline-offset:-2px; }
@media (pointer:coarse),(max-width:900px) {
	.sound-preview,input[type=number],input[type=text] { min-height:44px; }
	.sound-preview { min-width:44px; }
	.check { min-height:44px; }
}
@media (forced-colors:active) {
	.preset,.gallery,.sound-preview,input { border-color:ButtonText; }
	.preset[aria-pressed=true] { outline:2px solid Highlight; }
}
`;function Hd(e){xe(e,"pptx-ui-transitions-styles","pptx-ui-ribbon-transitions",Bd+hn)}var gn={none:"M5 3h26v18H5z",fade:"M5 3h26v18H5z M9 8h18 M9 12h18 M9 16h18",push:"M5 3h26v18H5z M10 12h14 M20 8l4 4-4 4",wipe:"M5 3h26v18H5z M18 3v18 M9 12h6 M12 9l3 3-3 3",split:"M5 3h26v18H5z M18 3v18 M15 12H9 M11 9l-3 3 3 3 M21 12h6 M25 9l3 3-3 3",reveal:"M5 3h18v13H5z M13 8h18v13H13z",cut:"M5 3h26v18H5z M21 3v7h10",cover:"M5 3h18v13H5z M13 8h18v13H13z M28 18 20 10 M20 15v-5h5",uncover:"M5 3h18v13H5z M13 8h18v13H13z M20 10l8 8 M28 13v5h-5"},Fd=gn.none;function jd(e,i){let r=(S,O)=>{let _=e.createElement(S);return O&&(_.className=O),_},t=(S,...O)=>{let _=e.createElement("pptx-ui-ribbon-group");return _.dataset.ribbonGroup=S,_.append(...O),_},a=(...S)=>{let O=r("div","stack");return O.append(...S),O},o=(S,O,_,B=!1)=>{let G=e.createElement("pptx-ui-ribbon-command");return B||G.setAttribute("compact",""),G.setAttribute("icon",O),S?(G.dataset.ribbonControl=S,G.addEventListener("command-request",le=>{le.stopPropagation(),i(_)})):G.addEventListener("click",()=>i(_)),G},n=(S,O="field")=>{let _=r("label",O);return _.dataset.ribbonControl=S,_},s=o("transitions.preview.preview","play",{kind:"preview"},!0),l=r("div","gallery"),p=r("div","strip");l.dataset.ribbonControl="transitions.transitionToThisSlide.gallery";let c=Kr.map(S=>{let O=r("button","preset");O.type="button",O.dataset.pptxCompact="";let _=e.createElementNS("http://www.w3.org/2000/svg","svg");_.setAttribute("viewBox","0 0 36 24"),_.setAttribute("aria-hidden","true"),_.setAttribute("class","tile-icon");let B=e.createElementNS("http://www.w3.org/2000/svg","path");B.setAttribute("d",gn[S.type]??Fd),_.append(B);let G=r("span","name");return O.append(_,G),O.addEventListener("click",()=>i({kind:"preset",value:S.type})),p.append(O),{preset:S,button:O,name:G}}),b=r("button","more");b.type="button",b.dataset.pptxCompact="";let d=e.createElementNS("http://www.w3.org/2000/svg","svg");d.setAttribute("viewBox","0 0 20 20"),d.setAttribute("aria-hidden","true"),d.setAttribute("class","more-icon");let u=e.createElementNS("http://www.w3.org/2000/svg","path");u.setAttribute("d","M5 7.5 10 12.5 15 7.5"),d.append(u),b.append(d),l.append(p,b),un(l,p,b);let f,h=r("input","sound-file");h.type="file",h.accept="audio/*",h.addEventListener("change",()=>{let S=h.files?.[0];h.value="",S&&i({kind:"soundFile",file:S})});let m=n("transitions.timing.sound"),x=r("span"),T=r("pptx-ui-select");T.addEventListener("change",()=>{T.value===Gr?(h.click(),T.value=Et(f?.transition)):i({kind:"sound",value:T.value})});let w=r("button","sound-preview");w.type="button",w.dataset.pptxCompact="";let k=e.createElementNS("http://www.w3.org/2000/svg","svg");k.setAttribute("viewBox","0 0 20 20"),k.setAttribute("aria-hidden","true");let I=e.createElementNS("http://www.w3.org/2000/svg","path");I.setAttribute("d",se.play),k.append(I),w.append(k),w.addEventListener("click",()=>i({kind:"soundPreview"})),m.append(x,T,w);let $=n("transitions.timing.duration"),E=r("span"),v=r("input");v.type="number",v.min="0",v.max=String(Ot),v.step="0.25",v.addEventListener("input",()=>{let S=Number(v.value);v.value!==""&&Number.isFinite(S)&&i({kind:"duration",value:Math.min(Ot,Math.max(0,S))})}),$.append(E,v);let L=o("transitions.timing.applyToAll","copy",{kind:"applyToAll"}),P=r("span","caption"),D=(S,O)=>{let _=n(S,"field check"),B=e.createElement("pptx-ui-checkbox"),G=r("span");return B.addEventListener("change",()=>i(O(B.checked))),_.append(B,G),{row:_,box:B,text:G}},A=D("transitions.timing.advanceOnClick",S=>({kind:"advanceOnClick",value:S})),R=D("transitions.timing.advanceAfter",S=>({kind:"advanceAfter",value:S})),g=r("input");g.type="text",g.addEventListener("change",()=>i({kind:"advanceAfterText",value:g.value})),R.row.append(g);let y=o(void 0,"panelRight",{kind:"inspector"},!0);y.setAttribute("caret",""),y.classList.add("inspector");let C={preview:t("transitions.preview",s),gallery:t("transitions.transitionToThisSlide",l,y),timing:t("transitions.timing",a(m,$,L),a(P,A.row,R.row),h)},N=[C.preview,C.gallery,C.timing],M="";return{layout:N,sync:S=>{let O=(K,ee,at)=>Ya(S,K,ee,at);f=S;let{draft:_,editable:B}=S;C.preview.setAttribute("label",O("pptx.ribbon.preview","Preview")),C.gallery.setAttribute("label",O("pptx.ribbon.transitionToThisSlide","Transition to This Slide")),C.timing.setAttribute("label",O("pptx.animations.timing","Timing")),s.setAttribute("label",O("pptx.ribbon.preview","Preview")),s.setAttribute("title",O("pptx.ribbon.previewTransition","Preview transition"));let G=O("pptx.ribbon.moreTransitions","More Transitions");b.setAttribute("aria-label",G),b.title=G;for(let{preset:K,button:ee,name:at}of c){let Jt=O(K.labelKey,K.type[0].toUpperCase()+K.type.slice(1));at.textContent=Jt,ee.title=O("pptx.ribbon.transitionTitle","{{name}} transition",{name:Jt}),ee.setAttribute("aria-pressed",String(_.type===K.type)),ee.disabled=!B}x.textContent=O("pptx.ribbon.sound","Sound:"),T.setAttribute("aria-label",x.textContent);let le=Vr(S.transition).map(K=>({value:K.value,label:K.i18nKey?O(K.i18nKey,K.i18nKey):K.label??K.value})),Yt=JSON.stringify(le);Yt!==M&&(M=Yt,T.replaceChildren(...le.map(K=>{let ee=r("option");return ee.value=K.value,ee.textContent=K.label,ee}))),T.value=Et(S.transition),T.disabled=!B;let Xt=O("pptx.animation.sound.preview","Preview sound");w.setAttribute("aria-label",Xt),w.title=Xt,w.disabled=!qr(S.transition),E.textContent=O("pptx.ribbon.duration","Duration:"),v.title=O("pptx.ribbon.transitionDurationTitle","Transition duration in seconds"),v.matches(":focus")||(v.value=String(_.durationSec)),v.disabled=!B,L.setAttribute("label",O("pptx.headerFooter.applyToAll","Apply to All")),L.setAttribute("title",O("pptx.ribbon.applyTransitionToAll","Apply transition to all slides")),L.toggleAttribute("disabled",!B),P.textContent=O("pptx.ribbon.advanceSlide","Advance Slide"),A.text.textContent=O("pptx.ribbon.onMouseClick","On Mouse Click"),A.box.setAttribute("aria-label",A.text.textContent),A.box.checked=_.advanceOnClick,A.box.disabled=!B,R.text.textContent=O("pptx.ribbon.afterDuration","After:"),R.box.setAttribute("aria-label",R.text.textContent),R.box.checked=_.advanceAfter,R.box.disabled=!B;let Zt=O("pptx.ribbon.advanceAfterSeconds","Advance after specified duration");g.setAttribute("aria-label",Zt),g.title=Zt,g.matches(":focus")||(g.value=_.advanceAfterText),g.disabled=!B||!_.advanceAfter,y.setAttribute("label",O("pptx.animations.effectOptions","Effect Options")),y.setAttribute("title",O("pptx.ribbon.openInspectorTransitions","Open Inspector for full transition options")),y.setAttribute("pressed",String(!!S.inspectorOpen)),y.toggleAttribute("active",!!S.inspectorOpen)}}}var Gd="input[type=text],input[type=number],select";function Vd(e){if(e.get("pptx-ui-ribbon-transitions"))return;class i extends HTMLElement{model={draft:{...Ur},editable:!1};view=jd(this.ownerDocument,t=>{Xa(this.model,t)&&this.dispatchEvent(new CustomEvent("transitions-request",{detail:t,bubbles:!0,composed:!0})),setTimeout(()=>this.view.sync(this.model))});constructor(){super(),this.addEventListener("keydown",t=>{(t.target?.matches?.(Gd)||[" ","Enter","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(t.key))&&t.stopPropagation()}),this.addEventListener("focusout",()=>setTimeout(()=>this.view.sync(this.model)))}get state(){return this.model}set state(t){this.model=t,this.render()}connectedCallback(){Hd(this.ownerDocument),this.render()}render(){this.view.layout.forEach((t,a)=>{this.children[a]!==t&&this.insertBefore(t,this.children[a]??null)}),this.view.sync(this.model)}}H(e,"pptx-ui-ribbon-transitions",i)}var qd=`
:host { display:inline-flex; align-items:stretch; flex:none; color:var(--pptx-foreground,#f8fafc); font:inherit; }
.stack { display:flex; flex-direction:column; justify-content:flex-start; gap:2px; }
.guides { display:contents; }
`;function Kd(e){xe(e,"pptx-ui-view-styles","pptx-ui-ribbon-view",qd)}var q=e=>e,Ud=[q({id:"view.presentationViews.normal",icon:"panelTop",command:"normal",label:["pptx.view.normal","Normal"],title:["pptx.statusBar.normalView","Normal view"]}),q({id:"view.presentationViews.slideSorter",icon:"layoutGrid",command:"slideSorter",label:["pptx.slideSorter.title","Slide Sorter"],title:["pptx.view.slideSorterTooltip","Slide Sorter view"]}),q({id:"view.presentationViews.outline",icon:"indent",command:"outline",label:["pptx.view.outlineView","Outline View"],title:["pptx.view.outlineViewTooltip","Outline view: edit the deck as indented text"]}),q({id:"view.presentationViews.notesPage",icon:"stickyNote",command:"notesPage",label:["pptx.view.notesPage","Notes Page"],title:["pptx.view.notesPageTooltip","Notes Page view: each slide above its notes"]}),q({id:"view.presentationViews.readingView",icon:"book",command:"readingView",label:["pptx.view.readingView","Reading View"]})],Wd=[q({id:"view.masterViews.slideMaster",icon:"presentation",command:"slideMaster",label:["pptx.master.title","Slide Master"],title:["pptx.view.slideMasterTooltip","Edit slide masters and layouts"]}),q({id:"view.masterViews.handoutMaster",icon:"grid",command:"handoutMaster",label:["pptx.master.handoutMasterTitle","Handout Master"]}),q({id:"view.masterViews.notesMaster",icon:"stickyNote",command:"notesMaster",label:["pptx.master.notesMasterTitle","Notes Master"]})],Yd=[{id:"view.show.ruler",option:"showRulers",label:["pptx.ruler.rulers","Rulers"]},{id:"view.show.gridlines",option:"showGrid",label:["pptx.grid.grid","Grid"],title:["pptx.grid.toggleGrid","Toggle Grid"]},{id:"view.show.guides",option:"showGuides",label:["pptx.view.guides","Guides"],title:["pptx.ribbon.toggleGuides","Toggle center guide lines"]},{id:"view.show.snapToGrid",option:"snapToGrid",label:["pptx.grid.snapToGrid","Snap to Grid"],title:["pptx.ribbon.snapToGridTitle","Snap elements to grid while moving"]}],Xd=[q({id:"view.show.selectionPane",icon:"list",command:"selectionPane",compact:!0,label:["pptx.view.selection","Selection"],title:["pptx.selectionPane.title","Selection Pane"]}),q({id:"view.show.eyedropper",icon:"pipette",command:"eyedropper",compact:!0,label:["pptx.ribbon.eyedropper","Eyedropper"],title:["pptx.view.eyedropperTooltip","Eyedropper: sample a colour from the slide"]}),q({id:"view.show.snapToShape",icon:"grid",option:"snapToShape",compact:!0,label:["pptx.grid.snapToShape","Snap to Shape"]})],Zd=[q({id:"view.zoom.zoom",icon:"zoomIn",label:["pptx.slideSorter.zoom","Zoom"]}),q({id:"view.zoom.fitToWindow",icon:"maximize",command:"zoomToFit",label:["pptx.view.zoomToFit","Zoom to Fit"],title:["pptx.view.zoomToFitTooltip","Zoom to fit slide in window"]})],Jd=[q({id:"view.colorGrayscale.color",icon:"colorMode",colorMode:"color",compact:!0,label:["pptx.view.colorMode.color","Color"],title:["pptx.view.colorMode.colorTooltip","Show the slides in color"]}),q({id:"view.colorGrayscale.grayscale",icon:"grayMode",colorMode:"grayscale",compact:!0,label:["pptx.view.colorMode.grayscale","Grayscale"],title:["pptx.view.colorMode.grayscaleTooltip","Show the slides in grayscale"]}),q({id:"view.colorGrayscale.blackAndWhite",icon:"bwMode",colorMode:"blackAndWhite",compact:!0,label:["pptx.view.colorMode.blackAndWhite","Black and White"],title:["pptx.view.colorMode.blackAndWhiteTooltip","Show the slides in black and white"]})],Qd=q({id:"view.window.macros",icon:"code",label:["pptx.view.macros","Macros"]});function ep(e,i,r,t=()=>{}){let a=new Map,o=(w,...k)=>{let I=e.createElement("pptx-ui-ribbon-group");return I.dataset.ribbonGroup=w,I.append(...k),a.set(w,I),I},n=(...w)=>{let k=e.createElement("div");return k.className="stack",k.append(...w),k},s=new Map,l=(w,k=!0)=>{let I=e.createElement("pptx-ui-ribbon-command");return k&&(I.dataset.ribbonControl=w.id),I.setAttribute("icon",w.icon),I.toggleAttribute("compact",!!w.compact),w.id==="view.zoom.zoom"?I.addEventListener("command-request",$=>{$.stopPropagation(),r()}):w.id==="view.window.macros"?I.addEventListener("command-request",$=>{$.stopPropagation(),Aa(I,"macros")}):w.colorMode?I.addEventListener("command-request",$=>{$.stopPropagation();let E=Lt(I);E&&w.colorMode&&ja(E,w.colorMode),t()}):(w.command!==void 0||w.option!==void 0)&&I.addEventListener("command-request",$=>{$.stopPropagation(),w.command?i({kind:"command",value:w.command}):w.option&&i({kind:"option",value:w.option,enabled:!I.hasAttribute("active")})}),s.set(w.id,{el:I,spec:w}),I},p=Yd.map(w=>{let k=e.createElement("pptx-ui-ribbon-toggle");return k.dataset.ribbonControl=w.id,k.addEventListener("toggle-request",I=>{I.stopPropagation(),i({kind:"option",value:w.option,enabled:I.detail.checked})}),{el:k,item:w}}),c=w=>{let k=e.createElement("pptx-ui-ribbon-command");return k.setAttribute("compact",""),k.setAttribute("icon","ruler"),k.addEventListener("click",()=>i({kind:"guide",axis:w})),k},b=c("h"),d=c("v"),u=e.createElement("span");u.className="guides",u.dataset.ribbonControl="view.show.addGuide",u.append(b,d);let f=l({id:"view.window.templateEditing",icon:"panelTop",option:"templateEditing",label:["pptx.ribbon.templatesOff","Templates Off"]});f.dataset.testid="template-edit-toggle";let h=Xd.map(w=>l(w)),m=[o("view.presentationViews",...Ud.map(w=>l(w))),o("view.masterViews",...Wd.map(w=>l(w))),o("view.show",n(...p.slice(0,3).map(({el:w})=>w)),n(p[3].el,h[2],h[0]),n(h[1],u)),o("view.colorGrayscale",n(...Jd.map(w=>l(w)))),o("view.zoom",...Zd.map(w=>l(w))),o("view.window",f,l(Qd))],x=a.get("view.colorGrayscale");x.dataset.ribbonPriority="-1",x.style.setProperty("--office-collapsed-group-label-max","56px"),a.get("view.window").dataset.ribbonPriority="1";let T={"view.presentationViews":["pptx.view.presentationViews","Presentation Views"],"view.masterViews":["pptx.view.masterViews","Master Views"],"view.show":["pptx.view.show","Show"],"view.colorGrayscale":["pptx.view.colorGrayscale","Color/Grayscale"],"view.zoom":["pptx.slideSorter.zoom","Zoom"],"view.window":["pptx.view.window","Window"]};return{layout:w=>m.filter(k=>k.dataset.ribbonGroup!=="view.zoom"||w.zoomAvailable!==!1),sync:w=>{let k=Fa(Lt(b)),I=E=>Rt(w,E[0],E[1]);for(let[E,v]of a)v.setAttribute("label",I(T[E]));let $={snapToShape:w.snapToShape,templateEditing:w.templateEditing,selectionPane:w.selectionPaneOpen,eyedropper:w.eyedropperActive};for(let{el:E,spec:v}of s.values()){let L=v.option??v.command??"";E.setAttribute("label",v.option==="templateEditing"&&w.templateEditing?I(["pptx.ribbon.templatesOn","Templates On"]):I(v.label)),E.setAttribute("title",I(v.title??v.label)),v.colorMode&&(E.setAttribute("pressed",String(v.colorMode===k)),E.toggleAttribute("active",v.colorMode===k)),L in $&&(E.setAttribute("pressed",String(!!$[L])),E.toggleAttribute("active",!!$[L]));let P=L==="templateEditing"||Ua.some(D=>D===L);E.toggleAttribute("disabled",v.id==="view.window.macros"&&!E.closest("[data-office-vba]:not([disable-macros])")||v.id==="view.zoom.zoom"&&!w.zoom||P&&!w.editable),E.toggleAttribute("hidden",L==="selectionPane"&&w.selectionPaneAvailable===!1||L==="eyedropper"&&w.eyedropperAvailable===!1)}for(let{el:E,item:v}of p)E.setAttribute("label",I(v.label)),E.setAttribute("title",I(v.title??v.label)),w[v.option]?E.setAttribute("checked",""):E.removeAttribute("checked");b.setAttribute("label",I(["pptx.view.hGuide","H Guide"])),b.setAttribute("title",I(["pptx.view.addHorizontalGuide","Add horizontal guide"])),d.setAttribute("label",I(["pptx.view.vGuide","V Guide"])),d.setAttribute("title",I(["pptx.view.addVerticalGuide","Add vertical guide"]))}}}function tp(e,i,r){if(e.querySelector("office-ui-dialog[data-view-zoom]"))return;let t=e.ownerDocument,a=(u,f)=>Rt(i,u,f),o=t.createElement("div"),n=t.createElement("label"),s=t.createElement("input");s.type="number",s.required=!0,s.min=String(aa),s.max=String(oa),s.value=String(Math.round(r.getPercent())),s.style.width="8ch",n.append(a("pptx.view.zoomPercent","Zoom percentage")," ",s);let l=t.createElement("div");l.style.cssText="display:flex;flex-wrap:wrap;gap:6px;margin-block:12px";let p=!1,c=He(e,o,b,()=>c.dialog.remove());c.dialog.dataset.viewZoom="",c.dialog.style.setProperty("--office-dialog-width","min(380px, calc(100vw - 32px))");function b(){if(p)r.fit();else if(s.validity.valid)r.setPercent(s.valueAsNumber);else return;c.dialog.close()}function d(){for(let u of l.querySelectorAll("button"))u.setAttribute("aria-pressed",String(p?u.dataset.percent==="fit":u.dataset.percent===s.value));c.sync(a("pptx.slideSorter.zoom","Zoom"),a("pptx.common.close","Close"),a("pptx.common.cancel","Cancel"),a("pptx.common.ok","OK"),p||s.validity.valid)}for(let u of[400,200,100,75,50,33,25,"fit"]){let f=t.createElement("button");f.type="button",f.dataset.percent=String(u),f.textContent=u==="fit"?a("pptx.view.zoomToFit","Zoom to Fit"):u+"%",f.addEventListener("click",()=>{p=u==="fit",s.value=p?"100":String(u),d()}),l.append(f)}s.addEventListener("input",()=>{p=!1,d()}),s.addEventListener("keydown",u=>{u.key==="Enter"&&(u.preventDefault(),b())}),o.append(n,l),d(),c.dialog.show()}function ip(e){if(e.get("pptx-ui-ribbon-view"))return;class i extends HTMLElement{model={editable:!1,showRulers:!1,showGrid:!1,showGuides:!1,snapToGrid:!1,snapToShape:!1,templateEditing:!1};view=ep(this.ownerDocument,t=>{Wa(this.model,t)&&this.dispatchEvent(new CustomEvent("view-request",{detail:t,bubbles:!0,composed:!0})),queueMicrotask(()=>this.view.sync(this.model))},()=>{let t=this.parentElement;t&&this.model.zoom&&tp(t,this.model,this.model.zoom)},()=>this.view.sync(this.model));get state(){return this.model}set state(t){this.model=t,this.render()}connectedCallback(){Kd(this.ownerDocument),this.render()}render(){let t=this.view.layout(this.model);for(t.forEach((a,o)=>{this.children[o]!==a&&this.insertBefore(a,this.children[o]??null)});this.children.length>t.length;)this.lastElementChild?.remove();this.view.sync(this.model)}}H(e,"pptx-ui-ribbon-view",i)}var rp=`
:host {
	display: inline-flex;
	flex: none;
	align-items: flex-start;
	gap: 8px;
	color: var(--pptx-foreground, #f9fafb);
	font: inherit;
}
.column { display: flex; flex-direction: column; gap: 2px; }
label {
	display: flex;
	align-items: center;
	gap: 4px;
	min-height: 22px;
	padding: 0 4px;
	font-size: 10px;
	white-space: nowrap;
	cursor: pointer;
}
label:has([disabled]) { color: var(--pptx-muted-foreground, #9ca3af); cursor: not-allowed; }
@media (pointer: coarse), (max-width: 767px) {
	label { min-height: 44px; font-size: 12px; }
}
`;function ap(e){if(e.get("pptx-ui-slide-show-options"))return;class i extends HTMLElement{static observedAttributes=["disabled"];properties;optionLabels={};rows=new Map;constructor(){super();let t=this.attachShadow({mode:"open"});V(t,rp);let a=[document.createElement("div"),document.createElement("div")];for(let o of a)o.className="column";kt.forEach((o,n)=>{let s=document.createElement("label"),l=document.createElement("pptx-ui-checkbox"),p=document.createTextNode("");s.append(l,p),s.addEventListener("click",c=>{c.preventDefault(),c.target!==l&&l.click()}),a[n<3?0:1].append(s),this.rows.set(o.id,{checkbox:l,text:p}),l.addEventListener("change",c=>{c.stopPropagation();let b=Yr(o.id,l.checked);this.sync(),!this.disabled&&!o.unsupported&&b&&this.dispatchEvent(new CustomEvent("show-options-change",{detail:b,bubbles:!0,composed:!0}))}),l.addEventListener("input",c=>c.stopPropagation())}),a[1].append(document.createElement("slot")),t.append(...a)}connectedCallback(){this.sync()}attributeChangedCallback(){this.sync()}get presentationProperties(){return this.properties}set presentationProperties(t){this.properties=t,this.sync()}get labels(){return this.optionLabels}set labels(t){this.optionLabels=t??{},this.sync()}get disabled(){return this.hasAttribute("disabled")}set disabled(t){this.toggleAttribute("disabled",!!t)}sync(){for(let t of kt){let a=this.rows.get(t.id),o=this.optionLabels[t.id]??t.labelKey;a.text.textContent=o,a.checkbox.setAttribute("aria-label",o),a.checkbox.checked=Wr(this.properties,t.id),a.checkbox.disabled=this.disabled||t.unsupported}}}H(e,"pptx-ui-slide-show-options",i)}var op={notes:"M3.5 2.5h9v11h-9zM5 5.5h6M5 8h6M5 10.5h4",normal:"M2.5 3.5h11v8h-11zM6 12.5h4",sorter:"M2.5 3.5h4v4h-4zM9.5 3.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z",slideShow:"M2 3h12M13 3v6.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3M6 14l2-2.5 2 2.5",zoomOut:"M3.5 8h9",zoomIn:"M8 3.5v9M3.5 8h9"},Pe="pptx:status-",np={slideCount:0,activeSlideIndex:0,saveText:""};function sp(e){let i=e.translate??(o=>o),r=Math.max(0,e.slideCount),t=e.showViewModes!==!1,a=(o,n,s=!0)=>({id:o,icon:`${Pe}${o}`,label:i(n),pressed:e.viewMode===o,hidden:!t||!s});return{items:[{id:"counter",live:!0,text:r>0?i("pptx.statusBar.slideOf",{current:Math.min(Math.max(e.activeSlideIndex,0)+1,r),total:r}):i("pptx.statusBar.noSlides")},{id:"language",text:i("pptx.statusBar.language"),narrowHide:!0},{id:"save",text:e.saveText,tone:e.saveKind,narrowHide:!0},...e.fontText?[{id:"fonts",text:e.fontText,title:e.fontTitle,tone:"saving",narrowHide:!0}]:[],{id:"save-live",text:e.saveAnnouncement??"",live:!0,srOnly:!0}],toggles:[{id:"notes",icon:`${Pe}notes`,label:i("pptx.statusBar.toggleNotes"),text:i("pptx.notes.title"),pressed:e.notesExpanded===!0,hidden:!e.showNotes}],views:[a("normal","pptx.statusBar.normalView"),a("sorter","pptx.statusBar.slideSorter",e.showSorter!==!1),a("slideShow","pptx.statusBar.slideShow",e.showSlideShow!==!1)],zoom:{percent:e.zoomPercent??100,hidden:e.zoomPercent===void 0,outLabel:i("pptx.statusBar.zoomOut"),fitLabel:i("pptx.statusBar.zoomToFit"),inLabel:i("pptx.statusBar.zoomIn"),outIcon:`${Pe}zoomOut`,inIcon:`${Pe}zoomIn`}}}function lp(e){if(e.get("pptx-ui-status-bar"))return;for(let[a,o]of Object.entries(op))ye(`${Pe}${a}`,{d:o,viewBox:"0 0 16 16"});fr(e);let i=e.get("office-ui-status-bar"),r=Object.getOwnPropertyDescriptor(i.prototype,"state").set;class t extends i{static activateEvent="status-request";#e=np;constructor(){super(),this.shadowRoot&&V(this.shadowRoot,ne("pptx-ui-status-bar"))}connectedCallback(){super.connectedCallback(),this.#t()}get state(){return this.#e}set state(o){this.#e=o,this.#t()}#t(){r.call(this,sp(this.#e))}}H(e,"pptx-ui-status-bar",t)}function dp(e){if(e.get("pptx-ui-ribbon-actions"))return;wr(e);let i=e.get("office-ui-ribbon-actions");class r extends i{static commentsEvent="comments-toggle";static shareEvent="share-request";#e;constructor(){super(),this.shadowRoot&&V(this.shadowRoot,ne("pptx-ui-ribbon-actions"))}get state(){return this.#e}set state(a){this.#e=a,a&&Object.assign(this,a)}}H(e,"pptx-ui-ribbon-actions",r)}var pp=`:host {
	display: block;
}
`,cp=class extends J{static styles=Z(ne("pptx-ui-ribbon-customizer")+pp);static properties={state:{attribute:!1},ready:{state:!0}};#e;constructor(){super(),this.ready=!1}connectedCallback(){super.connectedCallback(),this.ready||this.#t()}disconnectedCallback(){this.#e?.abort(),super.disconnectedCallback()}async#t(){let{signal:e}=this.#e=new AbortController,i="pptx.options.ribbon.label",r=this.state?.translate(i),t=await ae(()=>import("./2J2VRD4P.js"),{host:this,title:r&&r!==i?r:"Customize Ribbon",translate:a=>this.state?.translate(a),signal:e});t&&(t.defineRibbonCustomizer(),this.ready=!0)}render(){return!this.ready||!this.state?X:F`<office-ui-ribbon-customizer
			product="powerpoint"
			tabs-only
			locale=${this.state.locale}
			.catalog=${this.state.catalog}
			.layout=${this.state.layout}
		></office-ui-ribbon-customizer>`}};function up(e){ze(e,"pptx-ui-ribbon-customizer",()=>cp)}var hp=`
:host { display: inline-flex; }
dialog { box-sizing: border-box; width: min(440px, calc(100vw - 32px)); max-height: calc(100vh - 32px);
 margin: auto; padding: 24px; border: 1px solid var(--pptx-border, #374151); border-radius: 10px;
 background: var(--pptx-background, #181b20); color: var(--pptx-foreground, #f9fafb); font: 14px/1.5 var(--pptx-font,var(--office-font,system-ui,sans-serif)); }
dialog::backdrop { background: #0008; }
h2 { margin: 0 0 12px; font-size: 18px; } p { margin: 0 0 20px; }
label { display: block; margin-bottom: 8px; }
pptx-ui-select { display: block; width: 100%; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 24px; }
footer button { padding: 8px 16px; min-height: 44px; border: 1px solid var(--pptx-border, #374151);
 border-radius: 6px; background: var(--pptx-secondary, #252830); color: inherit; font: inherit; cursor: pointer; }
footer button:last-child { background: var(--pptx-primary, #6366f1); color: var(--pptx-primary-foreground, #fff); }
footer button:focus-visible { outline: 2px solid var(--pptx-ring, #6366f1); outline-offset: 2px; }
@media (forced-colors: active) { dialog { background: Canvas; color: CanvasText; } footer button { color: ButtonText; } }
`;function bp(e){if(e.get("pptx-ui-subtitle-settings"))return;class i extends HTMLElement{current=Ke();text={title:"Subtitle Settings",language:"Spoken language",browserLanguage:"Browser language",description:"",apply:"Apply",cancel:"Cancel"};command;dialog;heading;description;languageLabel;language;apply;cancel;constructor(){super();let t=this.attachShadow({mode:"open"});V(t,hp),this.command=document.createElement("pptx-ui-ribbon-command"),this.command.setAttribute("data-ribbon-control","slideShow.captions.subtitleSettings"),this.command.setAttribute("icon","captions"),this.command.setAttribute("compact",""),this.dialog=document.createElement("dialog"),this.heading=document.createElement("h2"),this.description=document.createElement("p"),this.languageLabel=document.createElement("label"),this.language=document.createElement("pptx-ui-select"),this.language.id="spoken-language",this.languageLabel.htmlFor=this.language.id;let a=document.createElement("footer");this.cancel=document.createElement("button"),this.cancel.type="button",this.apply=document.createElement("button"),this.apply.type="button",a.append(this.cancel,this.apply),this.dialog.append(this.heading,this.description,this.languageLabel,this.language,a),t.append(this.command,this.dialog),this.command.addEventListener("command-request",()=>this.open()),this.cancel.addEventListener("click",()=>this.close()),this.dialog.addEventListener("cancel",o=>{o.preventDefault(),this.close()}),this.dialog.addEventListener("keydown",o=>{if(o.stopPropagation(),o.key==="Tab"){let n=this.language.shadowRoot?.querySelector("button"),s=[...n&&!n.disabled?[n]:[],this.cancel,this.apply],l=o.composedPath()[0],p=s.findIndex(c=>c===l);o.preventDefault(),s[(p+(o.shiftKey?s.length-1:1))%s.length].focus()}o.key==="Escape"&&(o.preventDefault(),this.close())}),this.apply.addEventListener("click",()=>{let o=Ke({spokenLanguage:this.language.value});this.dispatchEvent(new CustomEvent("subtitle-settings-change",{detail:o,bubbles:!0,composed:!0})),this.close()})}get settings(){return{...this.current}}set settings(t){this.current=Ke(t)}get labels(){return this.text}set labels(t){this.text={...this.text,...t},this.sync()}get languageDisabled(){return this.language.disabled}set languageDisabled(t){this.language.disabled=t}connectedCallback(){this.sync()}disconnectedCallback(){this.dialog.open&&this.dialog.close()}open(){this.dialog.open||(this.sync(),this.language.value=this.current.spokenLanguage,this.dialog.showModal(),this.language.shadowRoot?.querySelector("button")?.focus())}close(){this.dialog.close(),this.command.shadowRoot?.querySelector("button")?.focus()}sync(){this.command.setAttribute("label",this.text.title),this.dialog.setAttribute("aria-label",this.text.title),this.heading.textContent=this.text.title,this.description.textContent=this.text.description,this.languageLabel.textContent=this.text.language,this.language.setAttribute("aria-label",this.text.language),this.cancel.textContent=this.text.cancel,this.apply.textContent=this.text.apply,this.language.replaceChildren(...Ca.map(t=>{let a=document.createElement("option");return a.value=t,a.textContent=t==="auto"?this.text.browserLanguage:Ta(t),a}))}}H(e,"pptx-ui-subtitle-settings",i)}function mp(e){let i=e.closest("[data-pptx-editor-chrome]")??e.ownerDocument;for(let r of i.querySelectorAll("pptx-ui-mobile-bar")){let t=r.getBoundingClientRect();if(t.height>0&&t.width>0)return t.top}}function fp(e){let i=e?getComputedStyle(e):void 0,r=t=>Number.parseFloat(t??"")||0;return{top:r(i?.paddingTop),right:r(i?.paddingRight),bottom:r(i?.paddingBottom),left:r(i?.paddingLeft)}}function xn(e,i={}){if(e.hasAttribute("inline"))return()=>{};let r=e.closest("[data-pptx-editor-chrome]")?.querySelector('[data-pptx-chrome="body"]'),t=()=>{let o=r?.getBoundingClientRect(),n=fp(r),s=Math.max(0,(o?.top??0)+n.top),l=Math.min(window.innerHeight,(o?.bottom??window.innerHeight)-n.bottom),p=Math.max(0,(o?.left??0)+n.left),c=Math.min(window.innerWidth,(o?.right??window.innerWidth)-n.right),b=c-p<768;if(i.phoneSheet){let f=b?mp(e):void 0;f!==void 0&&(l=Math.min(l,f)),e.style.zIndex=b?"69":""}let d=b?c-p:Math.min(288,c-p),u=Math.max(0,l-s)*(b?.6:1);Object.assign(e.style,{left:`${c-d}px`,top:`${l-u}px`,width:`${d}px`,height:`${u}px`})};t();let a=typeof ResizeObserver>"u"?void 0:new ResizeObserver(t);return r&&a?.observe(r),window.addEventListener("resize",t),window.addEventListener("scroll",t,!0),()=>{a?.disconnect(),window.removeEventListener("resize",t),window.removeEventListener("scroll",t,!0)}}var gp=`
:host { display: block; position: fixed; z-index: 1090; box-sizing: border-box; width: 288px;
 color: var(--pptx-foreground, #e2e8f0); background: var(--pptx-card, #181c20);
 border-left: 1px solid var(--pptx-border, #33334d); box-shadow: -8px 0 24px #0002;
 font: 12px/1.4 var(--pptx-ui-font-family, var(--office-font, system-ui, sans-serif)); }
:host([inline]) { position: static; width: 100%; border: 0; box-shadow: none; }
:host([inline]) .close { display: none; }
* { box-sizing: border-box; }
.panel { display: flex; flex-direction: column; height: 100%; min-height: 0; }
header { display: flex; align-items: center; justify-content: space-between; padding: 10px; flex: none; }
h3 { margin: 0; font-size: 13px; font-weight: 600; }
.content { display: grid; gap: 10px; padding: 0 10px 10px; overflow-y: auto; min-height: 0; }
section { padding: 8px; border: 1px solid var(--pptx-border, #33334d); border-radius: 5px; }
h4, label > span { display: block; margin: 0 0 5px; color: var(--pptx-muted-foreground, #94a3b8); font-size: 10px; }
h4 { text-transform: uppercase; letter-spacing: .03em; font-weight: 500; }
input[type=text], pptx-ui-select { display: block; width: 100%; min-height: 28px; padding: 4px 6px;
 background: var(--pptx-background, #0e1114); border: 1px solid var(--pptx-border, #33334d);
 border-radius: 4px; color: inherit; font: inherit; }
button { color: inherit; font: inherit; background: var(--pptx-secondary, #20252b);
 border: 1px solid var(--pptx-border, #33334d); border-radius: 4px; padding: 5px 7px; cursor: pointer; }
button:hover { background: var(--pptx-accent, #33334d); }
button:disabled, input:disabled { opacity: .45; cursor: default; }
button:focus-visible, input:focus-visible, pptx-ui-select:focus-within { outline: 2px solid var(--pptx-ring, #ec6b3d); outline-offset: 2px; }
.close { border: 0; background: transparent; min-width: 28px; min-height: 28px; }
.presets, .colors { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.preset { text-align: left; font-size: 10px; min-height: 42px; }
.preset[aria-pressed=true] { border-color: var(--pptx-primary, #ec6b3d); }
.swatches { display: flex; height: 12px; overflow: hidden; border-radius: 2px; margin-bottom: 4px; }
.swatches span { flex: 1; }
.colors label { min-width: 0; }
.colors label > span { font-size: 9px; }
.color-row { display: flex; gap: 4px; }
input[type=color] { width: 28px; height: 28px; padding: 0; flex: none; border: 1px solid var(--pptx-border, #33334d); background: transparent; }
.color-row input[type=text] { min-width: 0; font: 10px monospace; }
.font-fields { display: grid; gap: 8px; }
.preview { padding: 8px; border-radius: 4px; display: grid; gap: 4px; margin-top: 8px; }
.actions { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid var(--pptx-border, #33334d); flex: none; }
.apply { flex: 1; background: var(--pptx-primary, #ec6b3d); color: var(--pptx-primary-foreground, #fff); border-color: transparent; }
@media (pointer: coarse), (max-width: 767px) { button, input[type=text], pptx-ui-select, .close { min-height: 44px; } }
@media (forced-colors: active) { :host, section, button, input { border-color: CanvasText; }
 button:focus-visible, input:focus-visible { outline-color: Highlight; } }
`;function xp(e,i){let r=e.ownerDocument,t=r.createElement("div");t.className="panel",t.setAttribute("role","dialog");let a=new Map;function o(A,R){a.set(A,[...a.get(A)??[],R])}function n(A,R,g=""){let y=r.createElement("button");return y.type="button",y.className=g,o(A,y),y.addEventListener("click",R),y}let s=r.createElement("header"),l=r.createElement("h3");o("title",l);let p=n("close",i.close,"close");s.append(l,p);let c=r.createElement("div");c.className="content";function b(A){let R=r.createElement("section"),g=r.createElement("h4");return o(A,g),R.append(g),c.append(R),R}function d(A){let R=r.createElement("label"),g=r.createElement("span");return o(A,g),R.append(g),R}let u=r.createElement("input");u.type="text",u.addEventListener("input",()=>i.edit(A=>({...A,name:u.value}))),b("themeName").append(u);let f=b("presetThemes"),h=r.createElement("div");h.className="presets";let m=wt.map(A=>{let R=r.createElement("button");R.type="button",R.className="preset",R.setAttribute("aria-label",A.name);let g=r.createElement("span");g.className="swatches";for(let y of["accent1","accent2","accent3","accent4","accent5","accent6"]){let C=r.createElement("span");C.style.backgroundColor=A.colorScheme[y]??"",g.append(C)}return R.append(g,r.createTextNode(A.name)),R.addEventListener("click",()=>i.edit(y=>({...y,name:A.name,colorScheme:{...A.colorScheme},fontScheme:{...y.fontScheme,majorFont:{...y.fontScheme.majorFont,latin:A.majorFont},minorFont:{...y.fontScheme.minorFont,latin:A.minorFont}}}))),h.append(R),R});f.append(h);let x=b("colorScheme"),T=r.createElement("div");T.className="colors";let w=ii.map(A=>{let R=d(yt[A]),g=r.createElement("div");g.className="color-row";let y=r.createElement("input");y.type="color";let C=r.createElement("input");C.type="text",C.maxLength=7;let N=M=>{/^#[\da-f]{6}$/iu.test(M)&&i.edit(S=>({...S,colorScheme:{...S.colorScheme,[A]:M}}))};return y.addEventListener("input",()=>N(y.value)),C.addEventListener("input",()=>N(C.value)),g.append(y,C),R.append(g),T.append(R),{slot:A,picker:y,hex:C}});x.append(T);let k=b("preview"),I=r.createElement("div");I.style.cssText="display:grid;grid-template-columns:repeat(12,1fr);gap:1px",k.append(I);let $=r.createElement("div");$.className="font-fields";let E=["majorFont","minorFont"].map((A,R)=>{let g=d(R===0?"headingFont":"bodyFont"),y=r.createElement("pptx-ui-select");return y.addEventListener("change",()=>i.edit(C=>({...C,fontScheme:{...C.fontScheme,[A]:{...C.fontScheme[A],latin:y.value}}}))),g.append(y),$.append(g),{key:A,select:y}});k.append($);let v=r.createElement("div");v.className="preview";let L=r.createElement("span"),P=r.createElement("span");o("headingSample",L),o("bodySample",P),v.append(L,P),k.append(v);let D=r.createElement("div");return D.className="actions",D.append(n("applyToPresentation",i.apply,"apply"),n("reset",i.reset)),t.append(s,c,D),e.append(t),{focus:()=>u.focus(),paint(A,R,g){for(let[y,C]of a)for(let N of C)N.textContent=R[y]??y;t.setAttribute("aria-label",R.title??"Edit Theme"),p.setAttribute("aria-label",R.close??"Close"),u.setAttribute("aria-label",R.themeName??"Theme name"),u.placeholder=R.themeNamePlaceholder??"",u.value=A.name,w.forEach(({slot:y,picker:C,hex:N})=>{let M=R[yt[y]]??y;C.setAttribute("aria-label",M),N.setAttribute("aria-label",`${M} hex`),C.value=Ae(A.colorScheme[y]),N.value=A.colorScheme[y]??""}),E.forEach(({key:y,select:C},N)=>{let M=A.fontScheme[y]?.latin??"",S=[...new Set([M,...Nr])].filter(Boolean);Array.from(C.options).map(O=>O.value).join("|")!==S.join("|")&&C.replaceChildren(...S.map(O=>{let _=r.createElement("option");return _.value=O,_.textContent=O,_})),C.value=M,C.setAttribute("aria-label",R[N===0?"headingFont":"bodyFont"]??y),C.disabled=g}),m.forEach((y,C)=>y.setAttribute("aria-pressed",String(A.name===wt[C].name))),I.replaceChildren(...(Or(A.colorScheme,y=>R[y]??y)??[]).flat().map(y=>{let C=r.createElement("span");return C.style.height="10px",C.style.backgroundColor=y.hex,C.title=`${y.colLabel}: ${y.rowLabel}`,C})),v.style.backgroundColor=Ae(A.colorScheme.lt1),Object.assign(L.style,{color:Ae(A.colorScheme.dk2),fontFamily:A.fontScheme.majorFont?.latin}),Object.assign(P.style,{color:Ae(A.colorScheme.dk1),fontFamily:A.fontScheme.minorFont?.latin}),t.querySelectorAll("input, button").forEach(y=>{y.disabled=y!==p&&g})}}}function vp(e){if(e.get("pptx-ui-theme-editor"))return;class i extends HTMLElement{current;draft=Ve();text={};locked=!1;dirty=!1;opener;undock;view;constructor(){super();let t=this.attachShadow({mode:"open"});V(t,gp),this.view=xp(t,{edit:a=>{this.locked||(this.draft=a(this.draft),this.dirty=!0,this.paint())},apply:()=>{this.locked||this.dispatchEvent(new CustomEvent("theme-editor-apply",{detail:structuredClone(this.draft),bubbles:!0,composed:!0}))},reset:()=>{this.locked||(this.draft=Ve(this.current),this.dirty=!1,this.paint())},close:()=>this.close()}),t.addEventListener("keydown",a=>{let o=a;o.stopPropagation(),o.key==="Escape"&&!o.defaultPrevented&&(o.preventDefault(),this.close())})}get theme(){return this.current}set theme(t){this.current=t,this.dirty||(this.draft=Ve(t)),this.paint()}get labels(){return this.text}set labels(t){this.text={...t},this.paint()}get disabled(){return this.locked}set disabled(t){this.locked=t,this.paint()}connectedCallback(){let t=document.activeElement;for(;t?.shadowRoot?.activeElement;)t=t.shadowRoot.activeElement;this.opener=t instanceof HTMLElement?t:void 0,this.undock=xn(this),this.paint(),this.hasAttribute("inline")||queueMicrotask(()=>{this.isConnected&&this.view.focus()})}disconnectedCallback(){this.undock?.(),document.activeElement===this&&this.opener?.focus()}close(){this.opener?.focus(),this.dispatchEvent(new CustomEvent("theme-editor-close",{bubbles:!0,composed:!0}))}paint(){this.view.paint(this.draft,this.text,this.locked)}}H(e,"pptx-ui-theme-editor",i)}var wp=`
:host { display: block; position: fixed; z-index: 1090; box-sizing: border-box; width: 288px;
 color: var(--pptx-foreground, #e2e8f0); background: var(--pptx-card, #181c20);
 border-left: 1px solid var(--pptx-border, #33334d); box-shadow: -8px 0 24px #0002;
 font: 12px/1.4 var(--pptx-ui-font-family, var(--office-font, system-ui, sans-serif)); }
:host([inline]) { position: static; width: 100%; border: 0; box-shadow: none; }
* { box-sizing: border-box; }
.panel { display: flex; flex-direction: column; height: 100%; min-height: 0; }
header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 10px 6px; flex: none; }
h3 { margin: 0; font-size: 14px; font-weight: 600; }
.options-row { display: flex; align-items: end; gap: 6px; padding: 0 10px 6px; flex: none; }
.picker { flex: 1; min-width: 0; }
.picker > span, .caption { display: block; color: var(--pptx-muted-foreground, #94a3b8); font-size: 11px; }
.picker > span { margin-bottom: 3px; }
.tabs { display: flex; gap: 2px; padding: 0 10px; border-bottom: 1px solid var(--pptx-border, #33334d); flex: none; overflow-x: auto; }
.tabs button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; padding: 6px 8px; white-space: nowrap; }
.tabs button[aria-selected=true] { border-bottom-color: var(--pptx-primary, #ec6b3d); font-weight: 600; }
.content { display: grid; align-content: start; gap: 4px; padding: 6px 10px 12px; overflow-y: auto; min-height: 0; flex: 1; }
section { border-bottom: 1px solid var(--pptx-border, #33334d); padding-bottom: 6px; }
.section-toggle { display: flex; width: 100%; align-items: center; gap: 6px; border: 0; background: transparent; padding: 6px 0; font-weight: 600; text-align: left; }
.section-toggle::before { content: ''; width: 0; height: 0; border-left: 5px solid currentColor; border-top: 4px solid transparent; border-bottom: 4px solid transparent; transition: transform .12s; }
.section-toggle[aria-expanded=true]::before { transform: rotate(90deg); }
.fields { display: grid; gap: 6px; padding: 2px 0 4px 11px; }
.radio-group { border: 0; margin: 0; padding: 0; display: grid; gap: 3px; }
.radio-group legend { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.choice, .field-checkbox { display: flex; align-items: center; gap: 6px; }
.choice .caption, .field-checkbox .caption { color: inherit; font-size: 12px; }
.choice:has(pptx-ui-radio[disabled]) { opacity: .5; }
.field { display: grid; grid-template-columns: 1fr minmax(0, 112px) auto; align-items: center; gap: 6px; }
.field-checkbox { display: flex; }
.unit { color: var(--pptx-muted-foreground, #94a3b8); font-size: 11px; min-width: 14px; }
pptx-ui-select, input[type=number], input[type=text] { display: block; width: 100%; min-height: 26px; padding: 3px 6px; color: inherit; font: inherit;
 background: var(--pptx-background, #0e1114); border: 1px solid var(--pptx-border, #33334d); border-radius: 4px; }
input[type=color] { width: 44px; height: 26px; padding: 0; border: 1px solid var(--pptx-border, #33334d); background: transparent; justify-self: start; }
button { color: inherit; font: inherit; background: var(--pptx-secondary, #20252b);
 border: 1px solid var(--pptx-border, #33334d); border-radius: 4px; padding: 4px 8px; cursor: pointer; }
button:hover:not(:disabled) { background: var(--pptx-accent, #33334d); }
button:disabled, input:disabled { opacity: .5; cursor: default; }
.text-options[aria-pressed=true] { border-color: var(--pptx-primary, #ec6b3d); background: var(--pptx-accent, #33334d); }
.file-button { justify-self: start; }
.close { border: 0; background: transparent; min-width: 28px; min-height: 28px; font-size: 18px; line-height: 1; }
.note { margin: 2px 0 0; color: var(--pptx-muted-foreground, #94a3b8); font-size: 11px; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--pptx-ring, #ec6b3d); outline-offset: 1px; }
@media (pointer: coarse), (max-width: 767px) {
 pptx-ui-select, input[type=number], input[type=text], .close, .tabs button { min-height: 44px; }
 pptx-ui-radio, pptx-ui-checkbox { width: 20px; height: 20px; }
 .choice, .field-checkbox { min-height: 32px; }
 :host(:not([inline])) { border-left: 0; border-top: 1px solid var(--pptx-border, #33334d); border-radius: 12px 12px 0 0; }
}
@media (forced-colors: active) { :host, section, button, input, pptx-ui-select { border-color: CanvasText; }
 .tabs button[aria-selected=true] { border-bottom-color: Highlight; } }
`,Uo=e=>e;function yp(e){if(e.get("pptx-ui-chart-format-pane"))return;xr(e);let i=e.get("office-ui-chart-format-pane");class r extends i{static targetEvent="chart-format-target";static closeEvent="chart-format-close";static controlTags={select:"pptx-ui-select",radio:"pptx-ui-radio",checkbox:"pptx-ui-checkbox"};static replayed=[...i.replayed,"chartData"];#e;#t={series:[]};#i=Uo;#o;constructor(){super(),this.shadowRoot&&V(this.shadowRoot,wp)}get chartData(){return this.#e}set chartData(a){this.#e=a,this.#t={series:a?.series.map(({idx:o})=>({idx:o}))??[]},this.source=a&&$r(a)}get translateLabel(){return this.#i}set translateLabel(a){this.#i=a??Uo,super.translateLabel=(o,n)=>{let s=Dr(o),l=this.#i(s,n);return l===s?o:l}}connectedCallback(){super.connectedCallback(),this.#o=xn(this,{phoneSheet:!0})}disconnectedCallback(){super.disconnectedCallback(),this.#o?.()}get target(){return super.target}set target(a){this.#r(),super.target=a}#r(){let a=this.#e?.series,o=this.#t.series;a&&(a.length!==o.length||a.some(({idx:n},s)=>n!==o[s]?.idx))&&(this.chartData=this.#e)}#a(a){let o=gi({id:"",chartData:this.#t},a);return xi(o,{id:"",chartData:this.#e})}pickTarget(a){let o=this.#a(a);this.#r(),super.pickTarget(o)}commit(a){if(!this.#e)return;let o=this.#a(a.target),n=o==="chartArea"&&a.target!==o,s=n?null:_r(this.#e,{...a,target:o});if(!s){n&&(super.target=o,this.chartData=this.#e);return}o!==this.target&&(super.target=o),this.chartData=s,this.dispatchEvent(new CustomEvent("chart-format-change",{detail:{chartData:s,target:o},bubbles:!0,composed:!0}))}}H(e,"pptx-ui-chart-format-pane",r)}var Ep=30;function kp(e){return e.matches('button, [role="button"], [role="menuitem"]')?e:e.shadowRoot?.querySelector("button:not(:disabled)")??e.querySelector("button:not(:disabled)")??e}function Sp(e){let i=e.closest("[data-ribbon-group][data-collapsed]");!i||i.hasAttribute("data-open")||(i.shadowRoot?.querySelector(".face")??i.querySelector(':scope > [data-pptx-chrome="ribbon-collapse"]'))?.click()}function Wo(e,i){return e.querySelector(`[data-ribbon-control="${CSS.escape(i)}"]`)}function Ap(e,i){if(!i.startsWith(St))return!1;let r=i.slice(St.length),t=r.split(".")[0]??"",a=e.ownerDocument?.defaultView??globalThis.window,o=p=>{Sp(p);let c=kp(p);c.focus({preventScroll:!0}),c.click()},n=Wo(e,r);if(n&&n.getClientRects().length>0)return o(n),!0;In(e).find(p=>p.dataset.tab===t)?.click();let s=0,l=()=>{let p=Wo(e,r);p?o(p):s++<Ep&&a&&a.requestAnimationFrame(l)};return a?a.requestAnimationFrame(l):l(),!0}var Cp={save:"M3 2.5h8l2 2v9H3zM5 2.5v4h5v-4M5 13.5v-4h6v4",undo:"M6 4 3 7l3 3M3 7h6.5a3.5 3.5 0 0 1 0 7H8",redo:"M10 4l3 3-3 3M13 7H6.5a3.5 3.5 0 0 0 0 7H8",play:"M4.5 3v10l8-5z",printer:"M4.5 6V2.5h7V6M4.5 11.5h-2v-5h11v5h-2M4.5 9.5h7v4h-7z",fileDown:"M9 2H4.5v12h7V4.5zM9 2v2.5h2.5M8 6.5v4M6.3 8.8 8 10.5l1.7-1.7",plus:"M8 3.5v9M3.5 8h9",spellCheck:"M2 10.5 4.5 4l2.5 6.5M3 8.5h3M8 9.5l2 2 4-5",zoomIn:"M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM10.8 10.8 14 14M7 5v4M5 7h4",zoomOut:"M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM10.8 10.8 14 14M5 7h4",search:"M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM10.8 10.8 14 14"},Yo={editing:!1,searchVisible:!1,autosave:{enabled:!1,statusKey:""},history:{canUndo:!1,canRedo:!1},quickAccess:{visible:!1,position:"above",showCommandLabels:!1,commandIds:[]}},Kt="pptx:title-",Tp=e=>e;function Pp(e,i){let r=e.translate??Tp,t=e.screenTip??(s=>s),a=e.autosave.toggleAvailable!==!1,{live:o}=e.autosave,n=Ja(e,i).map(s=>{let l=r(s.id==="save"?"pptx.titleBar.save":s.labelKey),p=s.id==="undo"?e.history.undoLabel:s.id==="redo"?e.history.redoLabel:null,c=p?p===Hr?r(p):r(s.id==="undo"?"pptx.toolbar.undoAction":"pptx.toolbar.redoAction",{action:p}):l;return{id:s.id,icon:`${Kt}${s.icon}`,label:l,title:t(c),disabled:s.id==="undo"&&!e.history.canUndo||s.id==="redo"&&!e.history.canRedo}});return{appMark:"P",fileName:e.fileName||r(Ea),status:e.editing?o?.status??r(e.autosave.statusKey):void 0,tone:e.autosave.enabled?e.autosave.tone:"idle",autosave:e.editing?{enabled:e.autosave.enabled,available:a,label:o?.label??r("pptx.titleBar.autoSave"),stateLabel:o?.stateLabel??r(e.autosave.enabled?"pptx.titleBar.autoSaveOn":"pptx.titleBar.autoSaveOff"),toggleLabel:r("pptx.titleBar.toggleAutoSave"),title:o?.hint??r(a?"pptx.titleBar.toggleAutoSave":"pptx.autosave.disabledByHost")}:void 0,quickAccess:{label:r("pptx.options.quickAccess.label"),items:n,showLabels:e.quickAccess.showCommandLabels},search:e.searchVisible?{placeholder:r("pptx.titleBar.searchPlaceholder"),label:r("pptx.titleBar.search"),heading:r("pptx.titleBar.searchCommands"),empty:r("pptx.titleBar.searchNoResults"),collapsed:e.searchCollapsed===!0,match:s=>Sa(s,r,e.commands).map(l=>({id:l.command,label:ka(l,r),category:l.category})),content:e.contentSearch===!1?void 0:s=>`${r("pptx.titleBar.searchContent")} \u201C${s}\u201D`,contentIcon:`${Kt}search`}:void 0}}function Lp(e){if(e.get("pptx-ui-title-bar"))return;for(let[a,o]of Object.entries(Cp))ye(`${Kt}${a}`,{d:o,viewBox:"0 0 16 16"});kr(e);let i=e.get("office-ui-title-bar"),r=Object.getOwnPropertyDescriptor(i.prototype,"state").set;class t extends i{static autosaveEvent="toggle-autosave";static searchEvent="command-search";static switchTag="pptx-ui-switch";static searchTag="pptx-ui-search";#e=Yo;constructor(){super(),this.shadowRoot&&V(this.shadowRoot,ne("pptx-ui-title-bar"))}get state(){return this.#e}set state(o){this.#e=o??Yo,this.#t()}connectedCallback(){this.#t(),super.connectedCallback()}attributeChangedCallback(o,n,s){super.attributeChangedCallback(o,n,s),this.#t()}fire(o,n,s=!1){let l=n?.command;if(o==="command-search"&&typeof l=="string"){let p=this.closest("[data-pptx-editor-chrome]")??this.ownerDocument;if(Ap(p,l))return!0}return super.fire(o,n,s)}activate(o){let[n,s]=o==="save"||o==="undo"||o==="redo"?[o,null]:["quick-command",{id:o}];this.dispatchEvent(new CustomEvent(n,{detail:s,bubbles:!0,composed:!0}))}rendered(){let o=this.shadowRoot?.querySelector('[part="search"]');o?.setAttribute("data-pptx-search-surface",""),o?.setAttribute("data-pptx-search-input","");let n=this.placement==="belowRibbon";this.toggleAttribute("data-pptx-title-bar",!n),n?this.setAttribute("data-pptx-quick-access","below"):this.removeAttribute("data-pptx-quick-access")}#t(){r.call(this,Pp(this.#e,this.placement))}}H(e,"pptx-ui-title-bar",t)}var Ip="group-launcher",Zc=`[data-pptx-chrome="${Ip}"]`;var Mp="ribbon-collapse",Jc=`[data-pptx-chrome="${Mp}"]`;var Gt=[["pptx-ui-search",po],["pptx-ui-open-places",so],["pptx-ui-connected-services",lo],["pptx-ui-color-grid",co],["pptx-ui-chart-data-sheet",wo],["pptx-ui-smartart-text-pane",Cs],["pptx-ui-checkbox",ao],["pptx-ui-radio",no],["pptx-ui-switch",oo],["pptx-ui-select",_t],["pptx-ui-slide-show-options",ap],["pptx-ui-compat-toasts",bo],["pptx-ui-dialog-footer",ho],["pptx-ui-mobile-bar",Bn],["pptx-ui-mobile-insert",ts],["pptx-ui-mobile-toolbar",as],["pptx-ui-paste-options",go],["pptx-ui-present-toolbar",js],["pptx-ui-presenter-console",qs],["pptx-ui-read-only-banner",mo],["pptx-ui-external-content-bar",fo],["pptx-ui-export-progress",vo],["pptx-ui-ribbon-command",Ce],["pptx-ui-ribbon-animations",kl],["pptx-ui-animation-effect-rows",Cl],["pptx-ui-ribbon-draw",Ol],["pptx-ui-ribbon-insert",Id],["pptx-ui-zoom-cover",Od],["pptx-ui-cameo-preview",$d],["pptx-ui-ribbon-home-clipboard",nd],["pptx-ui-ribbon-home-font",sd],["pptx-ui-ribbon-home-paragraph",ld],["pptx-ui-ribbon-home-editing",dd],["pptx-ui-ribbon-home-add-ins",pd],["pptx-ui-ribbon-home-slides",cd],["pptx-ui-ribbon-home-drawing",ud],["pptx-ui-ribbon-home-arrange-align",hd],["pptx-ui-ribbon-home-arrange-flip",bd],["pptx-ui-ribbon-home-arrange-order",md],["pptx-ui-ribbon-home-arrange-edit",fd],["pptx-ui-ribbon-home-font-picker",gd],["pptx-ui-ribbon-home-arrange-painter",xd],["pptx-ui-ribbon-home-arrange-shape",vd],["pptx-ui-ribbon-home-picture-size",wd],["pptx-ui-picture-ribbon",Ls],["pptx-ui-contextual-ribbon",Ns],["pptx-ui-ribbon-home-chart-selection",yd],["pptx-ui-ribbon-view",ip],["pptx-ui-ribbon-transitions",Vd],["pptx-ui-ribbon-group",zt],["pptx-ui-ribbon-section",fn],["pptx-ui-ribbon-add-in",zd],["pptx-ui-ribbon-gallery",nn],["pptx-ui-ribbon-toggle",uo],["pptx-ui-status-bar",lp],["pptx-ui-ribbon-actions",dp],["pptx-ui-ribbon-tabs",Mn],["pptx-ui-ribbon-customizer",up],["pptx-ui-notes-page",ss],["pptx-ui-notes-toolbar",fs],["pptx-ui-context-menu",xo],["pptx-ui-subtitle-settings",bp],["pptx-ui-theme-editor",vp],["pptx-ui-chart-format-pane",yp],["pptx-ui-format-section",Sn],["pptx-ui-title-bar",Lp],["pptx-ui-slide-clipboard",An],["pptx-ui-options-dialog",Ts],["pptx-ui-insert-chart-dialog",yo],["pptx-ui-pdf-export-dialog",Ds],["pptx-ui-insert-smartart-dialog",$s]];function Rp(){if(typeof window>"u"||!window.customElements)return;let e=window.customElements;if(Ks(e,Gt.map(([i])=>i)),br(document),!document.getElementById("pptx-ui-control-hosts")){let i=document.createElement("style");i.id="pptx-ui-control-hosts",i.textContent=mr(Rn+io,Gt.map(([r])=>r).join(",")),document.head.append(i)}for(let[i,r]of Gt)e.get(i)||(r(e),Us(e.get(i)))}var Qc=6;function Op(e,i){if(!e||!i)return!1;switch(i){case"bar3D":return!!e.barChart3D;case"line3D":return!!e.lineChart3D;case"area3D":return!!e.areaChart3D;case"pie3D":return!!e.pieChart3D;case"surface":return!!e.surfaceChart3D;default:return!1}}var Np=new WeakMap,Dp=new Map,$p=new Set(["x","y"]);function _p(e,i){let r=e,t=i,a=new Set([...Object.keys(r),...Object.keys(t)]);for(let o of a)if(!$p.has(o)&&r[o]!==t[o])return!1;return!0}function vn(e,i,r,t){if(i.has(e))return i.get(e)??null;let a=r.get(e.id),o=a&&_p(a.element,e)?a.view:t();return i.set(e,o),r.set(e.id,{element:e,view:o}),o}function zp(e){return vn(e,Np,Dp,()=>{let i=Xr(e);return i?{kind:"smartart",spec:i}:null})}function eu(e,i){return!i||e.type!=="smartArt"?null:zp(e)}var Bp=new WeakMap,Hp=new Map;function Fp(e){return vn(e,Bp,Hp,()=>{let i=Jr(e);if(!i||e.type!=="chart")return null;let r=e.chartData?.series.map(({idx:t})=>t)??[];return{kind:"chart",spec:i,seriesIndexes:r}})}function tu(e,i){return e.type!=="chart"||!Op(i,e.chartData?.chartType)?null:Fp(e)}var Wt={state:"pptx-three-state",select:"pptx-three-select",drag:"pptx-three-drag"};function wn(e,i){if(e.canSelect)if(i){let r=ve(e.chartData,i);r&&e.setSelection({elementId:e.elementId,part:vi(e.chartData,r)})}else e.selectedElementId===e.elementId&&e.setSelection(null)}function yn(e,i){if(!e.canSelect)return;if(i.phase==="move"){e.setDragValue?.(i.value);return}e.setDragValue?.(null);let{value:r}=i,t=ve(e.chartData,i.part);!e.commitChartData||!e.chartData||t?.pointIndex===void 0||e.commitChartData(Ei(e.chartData,t.seriesIndex,t.pointIndex,r))}var iu=16/9;var ru=2/3;var au=2*6e4;var ou=64*1024*1024;var nu=new Uint8Array([137,80,78,71,13,10,26,10]);Rp();function jp(e){return e.replace(/[A-Z]/gu,i=>`-${i.toLowerCase()}`)}function Gp(e,i){for(let[r,t]of Object.entries(i)){if(t==null)continue;let a=r.startsWith("--")||r.includes("-")?r:jp(r);e.style.setProperty(a,String(t))}}function Eu(e,i,r,t){let a=e.createElement(i);return r&&(a.className=r),t&&Gp(a,t),a}var Vp="http://www.w3.org/2000/svg";function ku(e,i,r){let t=e.createElementNS(Vp,i);return r&&qp(t,r),t}function qp(e,i){for(let[r,t]of Object.entries(i)){let a=wi(r,t);a!==void 0&&e.setAttribute(r,a)}}function Su(e,i){let r=e===void 0?"":String(e),t=i===void 0?"":String(i);return r&&t?`${r} ${t}`:r||t||void 0}var En=null;function Kp(e){let i=En?.get(e)??null;return i&&En?.delete(e),i}function Au(e){return{smartArt3D:e.smartArt3D,surfaceChart3D:e.surfaceChart3D,barChart3D:e.barChart3D,lineChart3D:e.lineChart3D,areaChart3D:e.areaChart3D,pieChart3D:e.pieChart3D}}function Cu(e,i,r){Ci(e.defaultView?.customElements);let t=Kp(r.spec)??e.createElement(Ai);return t.replaceChildren(...Array.from(i.childNodes)),t.spec=r.spec,t.interactive=r.interactive,t.selectedPart=r.selectedPart??null,t.textStyle=r.textStyle,i.appendChild(t),t}function Up(e,i){return e.type==="chart"&&!!i.interactive&&!!i.onChartPointChange&&!!i.selectedElementIds?.has(e.id)&&Mi(e)}function Tu(e,i){return e.type==="chart"&&i.chartPartSelection?.elementId===e.id?ve(e.chartData,i.chartPartSelection.part):null}function Pu(e,i,r,t){if(i.type!=="chart")return;let a=null,o={elementId:i.id,chartData:i.chartData,canSelect:Up(i,r),selectedElementId:r.chartPartSelection?.elementId??null,setSelection:s=>{s&&(e.selectedPart=s.part,r.onChartPartSelect?.(i,s.part))},setDragValue:s=>{if(s===null){a?.remove(),a=null;return}a||(a=t.ownerDocument.createElement("div"),a.className="pptxv-chart-drag-badge",t.appendChild(a)),a.textContent=yi(s)},commitChartData:s=>r.onChartPointChange?.(i,s)};kn.get(e)?.abort();let n=new AbortController;kn.set(e,n),e.addEventListener(Wt.select,s=>wn(o,s.detail.part),{signal:n.signal}),e.addEventListener(Wt.drag,s=>yn(o,s.detail),{signal:n.signal})}var kn=new WeakMap;export{Qc as a,eu as b,tu as c,Gp as d,Eu as e,ku as f,qp as g,Su as h,Au as i,Cu as j,Up as k,Tu as l,Pu as m};
