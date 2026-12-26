import{a as z}from"./2RHMJLCK.js";import{b as d}from"./N7UMPPMX.js";import{b as E,e as w,g as S,h as U}from"./4ALQXZAE.js";import"./BUNAH4CI.js";import{a as k,b as L}from"./KOHBBW34.js";import{b as O}from"./57ZN6YBB.js";import{c as f,e as C}from"./72GXGYVJ.js";import{a as N,d as P,e as M,f as $}from"./NSPPK7W6.js";import"./U5YOPDVN.js";import"./YEOP34HQ.js";import"./474C44DK.js";import{a as R,b as I}from"./57GBK7JX.js";import{a as v}from"./YNWVAHHI.js";import"./L5M4DL5H.js";import{b as q}from"./UR26SD6S.js";import"./PBIJMI26.js";import"./DAHXTKHC.js";import"./EXRX5JVK.js";import"./5NIEIW5N.js";import"./DRFX7TJ4.js";import"./MUKL3WUU.js";import"./5UGP6TND.js";import"./BRCJI6ZE.js";import"./B7MZ43VG.js";import{d as p,e as A,i as T}from"./UC7XIL4B.js";import"./BUQFVV62.js";import"./O3Y6374J.js";import"./Y7QWONCA.js";import"./PTNQ6PNH.js";import"./6EYUULWJ.js";import"./R3S24UN4.js";import{A as m,z as x}from"./WTQ3RKK6.js";import"./7RGBMJLA.js";import{A as y,x as u}from"./ZKYI3M6X.js";import"./B6LLMZPT.js";import"./4GV2AGQD.js";import"./W6QK4MU5.js";import"./5PGFNYCC.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import"./7HGMCL2U.js";import"./RVD4IDIC.js";import"./5C7XULRA.js";import"./4LBHXTQ5.js";import"./VLHGUYIN.js";import"./KRM4QATO.js";import"./HWGFJOG4.js";import"./PFGR5Z5D.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./GTXINLME.js";var j=`/* The Equation tab's galleries and the in-place equation editor, added with them on first use */
.ribbon-popover.dve-equation-gallery {
	display: flex;
	flex-direction: column;
	gap: 4px;
	width: min(92vw, 460px);
	max-height: min(70vh, 520px);
	overflow-y: auto;
}
.dve-equation-gallery-heading {
	padding: 4px 6px 2px;
	border-bottom: 1px solid var(--line);
	color: var(--muted);
	font-size: 12px;
	font-weight: 600;
}
.dve-equation-gallery-menu {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
	gap: 4px;
}
.dve-equation-gallery button {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 4px;
	min-width: 44px;
	min-height: 56px;
	padding: 6px;
	border: 1px solid transparent;
	border-radius: 3px;
	background: none;
	color: var(--ink);
	font: inherit;
	font-family: 'Cambria Math', math, serif;
	font-size: 18px;
	cursor: pointer;
}
.dve-equation-gallery button:hover,
.dve-equation-gallery button:focus-visible {
	border-color: var(--line);
	background: var(--accent-soft);
	outline: none;
}
.dve-equation-gallery button:focus-visible {
	outline: 2px solid var(--blue);
	outline-offset: 1px;
}
.dve-equation-gallery[data-equation-gallery='builtIn'] .dve-equation-gallery-menu {
	grid-template-columns: 1fr;
}
.dve-equation-gallery .dve-equation-gallery-wide {
	align-items: flex-start;
	font-family: inherit;
	font-size: 12px;
}
.dve-equation-gallery-wide math {
	font-family: 'Cambria Math', math, serif;
	font-size: 16px;
}
.dve-equation-gallery .dve-equation-gallery-commands {
	border-top: 1px solid var(--line);
	padding-top: 4px;
}
.dve-equation-gallery-commands button {
	min-height: 32px;
	align-items: flex-start;
	font-family: inherit;
	font-size: 12px;
}
/* Word shows the symbols in a wide grid. */
.ribbon-popover.dve-equation-gallery[data-equation-gallery='symbols'] {
	width: min(92vw, 560px);
}
.dve-equation-gallery .dve-equation-symbol-grid {
	grid-template-columns: repeat(auto-fill, minmax(34px, 1fr));
	gap: 2px;
}
.dve-equation-symbol-grid button {
	min-width: 34px;
	min-height: 34px;
	padding: 2px;
	font-family: 'Cambria Math', 'STIX Two Math', math, serif;
	font-size: 18px;
	font-variant-emoji: text;
}
.dve-equation-editor {
	position: fixed;
	z-index: 900;
	display: flex;
	flex-direction: column;
	gap: 2px;
	padding: 4px;
	border: 1px solid var(--blue);
	border-radius: 4px;
	background: var(--surface);
	box-shadow: 0 4px 14px rgb(0 0 0 / 0.16);
}
.dve-equation-editor-input {
	box-sizing: border-box;
	width: 100%;
	min-height: 32px;
	padding: 4px 6px;
	border: 1px solid var(--line);
	border-radius: 3px;
	background: var(--surface);
	color: var(--ink);
	font:
		15px 'Cambria Math',
		math,
		serif;
}
.dve-equation-editor-input:read-only {
	color: var(--muted);
}
.dve-equation-editor-input:focus-visible {
	outline: 2px solid var(--blue);
	outline-offset: -1px;
}
.dve-equation-editor-part {
	color: var(--muted);
	font-size: 12px;
}
.dve-equation-editor-part[hidden] {
	display: none;
}
.dve-equation-editor-status:empty {
	display: none;
}
.dve-equation-editor-status {
	color: var(--ink);
	font-size: 12px;
}
`,D="This equation cannot be shown in Linear without changing it, so it is kept as it is.",G={tracked:"This equation has tracked changes its linear text cannot hold, so it is kept as it is. Accept or reject them to edit it.",formatting:"This equation mixes formatting its linear text cannot hold, so it is kept as it is.",content:"This equation has content its linear text cannot hold, so it is kept as it is."};function X(t,e,o){let i=p(t,"Equation editor");if(o<2)return{name:i,part:""};let n=A(t,"Equation {n} of {count}",{n:e+1,count:o});return{name:`${i}, ${n}`,part:n}}function _(t,e,o){if(o==="unicode"){let a=t.slice(0,e);if((a.match(/(?<!\\)"/g)??[]).length%2===0)return;let r=a.lastIndexOf('"'),s=t.indexOf('"',e);return s<0?void 0:[r,s+1]}let i=t.lastIndexOf("\\text{",e);if(i<0)return;let n=t.indexOf("}",i);return n>=e-1&&n>=i+6&&e>i?[i,n+1]:void 0}var F=new Set([..."([{|\u2016\u27E8\u230A\u2308\u3016&@\u2502"]),H=new Set([...")]}|\u2016\u27E9\u230B\u2309\u3017&@\u2502"]);function W(t,e,o){if(o==="latex"||/^[\p{L}\p{N}]+$/u.test(e))return e;let i=Array.from(t),n=i.indexOf(u);return F.has(i[n-1]??"")&&H.has(i[n+1]??"")?e:`(${e})`}function V(t){let e=Array.from(t);return e.map((o,i)=>o===u&&!(F.has(e[i-1]??"")&&H.has(e[i+1]??""))?`\u3016${o}\u3017`:o).join("")}function J(t,e){if(e==="latex")return t;let o=d().buildUpEquation(t,"latex",!1),i=o&&d().linearizeEquation(o,"unicode");return i?V(i):t}function Z(t,e){let[o="",i=""]=t.split("/"),n=d().equationStructure(o,i);return n&&J(n.latex,e)}function B(t,e){let o=y.find(i=>i.id===t);return o&&d().buildUpEquation(o.latex,"latex",e)}function tt(t,e,o){let i=o===void 0?null:t.state.doc.nodeAt(o);if(i&&o!==void 0){let s=B(e,!!i.attrs.display);s&&S(t,o,s);return}let{selection:n}=t.state;n instanceof m&&n.node.type.name==="equation"&&t.dispatch(t.state.tr.setSelection(x.create(t.state.doc,n.to)));let a=E(t.state),r=B(e,a);r&&w(t,r,a)}function et(t){let e=E(t.state);return w(t,d().emptyEquationXml(e),e)}function it(t,e){if(!t.editable)return;let o=t.state.tr;for(let[n,a,r]of U(t.state)){let s=ot(a,r,e),l=o.doc.nodeAt(n);!s||!l||s===a||(O(a,s),o=o.setNodeMarkup(n,void 0,{...l.attrs,omml:s}))}if(!o.docChanged)return;let{selection:i}=t.state;i instanceof m&&i.node.type.name==="equation"&&(o=o.setSelection(m.create(o.doc,o.mapping.map(i.from)))),t.dispatch(o)}function ot(t,e,o){let i=d().equationParts(t);if(i<2){let a=d().editableEquation(t,"unicode");return!a||a.linear===o?void 0:d().writeEditedEquation({...a,format:"unicode",display:e,linear:o})}let n=t;for(let a=0;a<i;a++){let r=d().editableEquation(n,"unicode",a);if(!r||r.linear===o)continue;let s=d().writeEditedEquation({...r,format:"unicode",display:!1,linear:o});n=(s&&d().replaceEquationPart(n,a,s))??n}return n}function K(){let t=document.createElement("style");return t.textContent=j,t}var nt=700,at=class{constructor(t){this.host=t,this.element=document.createElement("div"),this.element.className="dve-equation-editor",this.element.setAttribute("role","group"),this.input=document.createElement("input"),this.input.type="text",this.input.spellcheck=!1,this.input.autocomplete="off",this.input.className="dve-equation-editor-input",this.status=document.createElement("span"),this.status.className="dve-equation-editor-status",this.status.setAttribute("role","status"),this.counter=document.createElement("span"),this.counter.className="dve-equation-editor-part",this.counter.hidden=!0,this.element.append(K(),this.counter,this.input,this.status),this.input.addEventListener("input",e=>{e.isComposing||this.commit()}),this.input.addEventListener("compositionend",()=>this.commit()),this.input.addEventListener("keydown",e=>this.keydown(e)),this.input.addEventListener("select",()=>t.refresh()),this.input.addEventListener("keyup",()=>t.refresh()),this.input.addEventListener("pointerup",()=>t.refresh()),typeof ResizeObserver<"u"&&(this.observer=new ResizeObserver(this.reposition))}host;element;input;status;counter;part=0;parts=1;pos;committed="";edit;statusTimer;frame=0;observer;observed;reposition=()=>{this.frame||(this.frame=requestAnimationFrame(()=>(this.frame=0,this.place())))};get attachedAt(){return this.pos}get inPart(){return this.parts>1}get editable(){return this.edit!==void 0&&!this.input.readOnly}get normalText(){if(this.pos===void 0)return!1;let t=this.input.selectionStart??this.input.value.length;return!!_(this.input.value,t,this.host.format())}sync(t,e,o,i=e===this.pos){if(e===void 0)return this.detach();let n=t.state.doc.nodeAt(e);if(n?.type.name!=="equation")return this.detach();let a=String(n.attrs.omml),r=!i||this.pos===void 0;if(r&&(this.part=0),(r||a!==this.committed)&&this.load(a),this.pos=e,this.input.readOnly=!t.editable||!this.edit,this.label(),this.input.placeholder=p(this.host.locale(),"Type equation here."),!this.element.isConnected){let s=this.host.toolbar()?.getRootNode();(s instanceof ShadowRoot?s:document.body).append(this.element),window.addEventListener("scroll",this.reposition,!0),window.addEventListener("resize",this.reposition)}if(this.place(),this.reposition(),o&&(r||!this.input.matches(":focus"))){this.input.focus({preventScroll:!0});let s=this.input.value.indexOf(u);s>=0?this.input.setSelectionRange(s,s+1):this.input.setSelectionRange(this.input.value.length,this.input.value.length)}}label(){let{name:t,part:e}=X(this.host.locale(),this.part,this.parts);this.counter.hidden=!e,this.counter.textContent=e,this.element.setAttribute("aria-label",t),this.input.setAttribute("aria-label",t)}detach(){this.pos=void 0,this.part=0,this.parts=1,this.committed="",this.edit=void 0,this.frame&&cancelAnimationFrame(this.frame),this.frame=0,clearTimeout(this.statusTimer),this.observer?.disconnect(),this.observed?.classList.remove("dve-equation-editing"),this.observed=void 0,window.removeEventListener("scroll",this.reposition,!0),window.removeEventListener("resize",this.reposition),this.element.remove()}setStatus(t,e=!1){clearTimeout(this.statusTimer);let o=t?p(this.host.locale(),t):"";!o||e?this.status.textContent=o:this.statusTimer=setTimeout(()=>this.status.textContent=o,nt)}target(){return this.parts>1?this.part:void 0}load(t){let e=this.host.format();this.parts=d().equationParts(t),this.part=Math.min(this.part,this.parts-1);let o=this.target();this.edit=d().editableEquation(t,e,o),this.input.value=this.edit?.text??d().linearizeEquation(t,e,o)??"",this.committed=t;let i=this.edit?void 0:d().equationReadOnlyReason(t,e,o);this.setStatus(this.edit?void 0:G[i??"content"],!0),this.input.readOnly=!this.edit||!this.host.view()?.editable,this.label()}movePart(t){let e=this.host.view(),o=this.pos===void 0?null:e?.state.doc.nodeAt(this.pos),i=this.part+t;if(!o||this.parts<2||i<0||i>=this.parts)return!1;this.part=i,this.load(String(o.attrs.omml));let n=t>0?0:this.input.value.length;return this.input.setSelectionRange(n,n),this.host.refresh(),!0}anchor(t){let e=this.pos===void 0?null:t.nodeDOM(this.pos);if(e instanceof HTMLElement&&e.getClientRects().length>0){let i=(e.querySelector("math")??e).getBoundingClientRect();return{rect:i.width>0?i:e.getBoundingClientRect(),node:e}}let o=[...t.dom.getRootNode().querySelectorAll(".dve-print-selection")].map(i=>i.getBoundingClientRect()).filter(i=>i.width>0).at(-1);return o&&{rect:o}}place(){let t=this.host.view();if(!t||t.isDestroyed||this.pos===void 0)return;let e=this.anchor(t),o=e?.rect??t.dom.getBoundingClientRect();e?.node!==this.observed&&(this.observed?.classList.remove("dve-equation-editing"),this.observer?.disconnect(),this.observed=e?.node,this.observed&&this.observer?.observe(this.observed),this.observer?.observe(t.dom)),this.observed?.classList.add("dve-equation-editing"),this.observed?.style.setProperty("--dve-equation-editor-height",`${this.element.offsetHeight}px`);let i=Math.min(480,Math.max(240,o.width+40)),n=Math.max(4,Math.min(o.left-8,window.innerWidth-i-8));Object.assign(this.element.style,{left:`${n}px`,top:`${Math.min(o.bottom+4,window.innerHeight-48)}px`,width:`${i}px`})}commit(){let t=this.host.view(),e=this.pos===void 0?null:t?.state.doc.nodeAt(this.pos);if(!t||!e||this.pos===void 0||!this.edit||this.input.readOnly)return!1;let o=this.host.format(),i=this.target(),n=d().writeEditedEquation({text:this.input.value,format:o,display:i===void 0&&!!e.attrs.display,linear:this.edit.linear,frame:this.edit.frame}),a=n&&i!==void 0?d().replaceEquationPart(String(e.attrs.omml),i,n):n;return this.setStatus(a?void 0:o==="latex"?"This LaTeX could not be converted to an equation.":"This equation is nested too deeply to build up."),a?(this.committed=a,S(t,this.pos,a),this.reposition(),!0):!1}insert(t){if(!this.editable)return;let{input:e}=this,o=e.selectionStart??e.value.length,i=e.selectionEnd??o,n=e.value.slice(o,i),a=n&&t.includes(u)?t.replace(u,()=>W(t,n,this.host.format())):t;e.setRangeText(a,o,i,"end");let r=e.value.indexOf(u,o);r>=0&&r<o+a.length&&e.setSelectionRange(r,r+1),e.focus({preventScroll:!0}),this.commit()}toggleNormalText(){if(!this.editable)return;let{input:t}=this,e=this.host.format(),o=t.selectionStart??t.value.length,i=_(t.value,o,e);if(i){let[n,a]=i,r=t.value.slice(n+(e==="unicode"?1:6),a-1);t.setRangeText(r,n,a,"end")}else{let n=t.selectionEnd??o,a=t.value.slice(o,n),[r,s]=e==="unicode"?['"','"']:["\\text{","}"];t.setRangeText(`${r}${a}${s}`,o,n,"end");let l=o+r.length+a.length;t.setSelectionRange(l,l)}t.focus({preventScroll:!0}),this.commit()}setFormat(t){if(this.host.format()===t)return;this.host.setFormat(t);let e=this.host.view(),o=this.pos===void 0?null:e?.state.doc.nodeAt(this.pos);o&&(this.load(String(o.attrs.omml)),this.input.focus({preventScroll:!0}))}setLinear(t){if(!this.edit||this.pos===void 0||t===this.edit.linear)return;if(t&&!this.edit.canLinear)return this.setStatus(D,!0);let e=this.edit;this.edit={...this.edit,linear:t},this.commit()||(this.edit=e,this.setStatus(D,!0)),this.input.focus({preventScroll:!0})}exit(t){let e=this.host.view(),o=this.pos===void 0?null:e?.state.doc.nodeAt(this.pos);if(!e||!o||this.pos===void 0)return;let i=t?this.pos+o.nodeSize:this.pos;e.dispatch(e.state.tr.setSelection(x.create(e.state.doc,i))),v(e)}keydown(t){if(t.isComposing||t.keyCode===229)return;let{input:e}=this,o=e.selectionStart??0,i=e.selectionEnd??o,n=t.ctrlKey||t.metaKey;if(n&&!t.altKey&&/^[zy]$/i.test(t.key)){t.preventDefault();let a=this.host.toolbar(),r=t.key.toLowerCase()==="y"||t.shiftKey;a&&q(a,"ribbon-action",{type:"history",key:r?"redo":"undo"});return}if(t.key===" "&&this.host.format()==="unicode"&&this.editable){let a=d().mathAutoCorrect(e.value,o);a&&o===i&&(t.preventDefault(),e.value=a.text,e.setSelectionRange(a.caret,a.caret),this.commit())}else if(t.key==="Tab"&&!n&&!t.altKey){t.preventDefault();let a=e.value,r=t.shiftKey?a.lastIndexOf(u,Math.max(0,o-1)):a.indexOf(u,i),s=r>=0?r:t.shiftKey?a.lastIndexOf(u):a.indexOf(u);s>=0&&e.setSelectionRange(s,s+1)}else if(t.key==="ArrowRight"&&o===i&&i===e.value.length)t.preventDefault(),this.movePart(1)||this.exit(!0);else if(t.key==="ArrowLeft"&&o===i&&o===0)t.preventDefault(),this.movePart(-1)||this.exit(!1);else if(t.key==="Escape"||t.key==="Enter")t.preventDefault(),t.stopPropagation(),this.exit(!0);else if(t.key==="Backspace"&&e.value===""&&this.editable&&this.parts<2){t.preventDefault();let a=this.host.view(),r=this.pos,s=r===void 0?null:a?.state.doc.nodeAt(r);a?.editable&&s&&r!==void 0&&(a.dispatch(a.state.tr.delete(r,r+s.nodeSize)),v(a))}}},rt=0;function b(t,e,o=!1){let i=document.createElement("div");if(i.setAttribute("role","menu"),i.className="dve-equation-gallery-menu",o){let n=document.createElement("div");n.className="dve-equation-gallery-heading",n.id=`dve-equation-menu-${++rt}`,n.textContent=e,i.setAttribute("aria-labelledby",n.id),t.append(n)}else i.setAttribute("aria-label",e);return t.append(i),i}function g(t,e,o){let i=document.createElement("button");return i.type="button",i.setAttribute("role","menuitem"),i.setAttribute("aria-label",e),i.tabIndex=-1,i.title=e,i.addEventListener("mousedown",n=>n.preventDefault()),i.addEventListener("click",()=>{R(),o()}),t.append(i),i}function Q(t,e,o){let i=d().buildUpEquation(e,"latex",!1),n=i?k(i,!0):void 0,a=n&&L(t.ownerDocument,n,!1,o);a?t.append(a):t.textContent=o}function st(t){let e=()=>[...t.querySelectorAll('[role="menuitem"]')],o=i=>{if(i){for(let n of e())n.tabIndex=n===i?0:-1;i.focus({preventScroll:!1})}};t.addEventListener("keydown",i=>{let n=e(),a=n.indexOf(i.target);if(a<0)return;let r={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[i.key];if(r)o(n[(a+r+n.length)%n.length]);else if(i.key==="Home")o(n[0]);else if(i.key==="End")o(n.at(-1));else return;i.preventDefault()}),t.addEventListener("focusin",i=>{e().includes(i.target)&&o(i.target)})}function lt(t,e,o,i){let n=d().EQUATION_STRUCTURES.find(r=>r.id===e);if(!n)return;let a=[[o(n.name),n.structures.filter(r=>r.latex.includes(u))],[o("Common Structures"),n.structures.filter(r=>!r.latex.includes(u))]];for(let[r,s]of a){if(!s.length)continue;let l=b(t,r,!0);for(let c of s){let h=o(c.name),Y=`${e}/${c.id}`;Q(g(l,h,()=>i({type:"equation",key:"structure",value:Y})),c.latex,h)}}}function dt(t,e,o,i){let n=b(t,e("Built-In Equations"),!0);for(let s of y){let l=e(s.name),c=g(n,l,()=>o({type:"equation",key:"builtIn",value:s.id}));c.classList.add("dve-equation-gallery-wide");let h=document.createElement("span");h.className="gallery-name",h.textContent=l,c.append(h),Q(c,s.latex,l)}let a=b(t,e("Equation"));a.classList.add("dve-equation-gallery-commands");let r=(s,l)=>g(a,e(s),()=>o(l)).textContent=e(s);r("Insert New Equation",{type:"equation",key:"new"}),i&&r("Insert or Edit Equation\u2026",{type:"formatDialog",kind:"equation"})}function ut(t,e){let o=t.codePointAt(0).toString(16).toUpperCase().padStart(4,"0"),i=e.get(t);return`${t}${i?`, \\${i}`:""}, U+${o}`}function ht(t,e,o){let i=new Map;for(let[s,l]of Object.entries(d().MATH_AUTOCORRECT))i.has(l)||i.set(l,s);let n=document.createElement("select");n.setAttribute("aria-label",e("Symbol category")),n.className="dve-equation-symbol-category";for(let s of d().EQUATION_SYMBOLS)n.add(new Option(e(s.name),s.id));t.append(n);let a=b(t,e(d().EQUATION_SYMBOLS[0].name));a.classList.add("dve-equation-symbol-grid");let r=()=>{a.replaceChildren();let s=d().EQUATION_SYMBOLS,l=s.find(h=>h.id===n.value)??s[0];a.setAttribute("aria-label",e(l.name));for(let h of l.symbols)g(a,ut(h,i),()=>o({type:"equation",key:"symbol",value:h})).append(`${h}\uFE0E`);let c=a.querySelector('[role="menuitem"]');c&&(c.tabIndex=0)};n.addEventListener("change",r),r()}function ct(t,e,o){let i=T(t),n=d().EQUATION_GALLERY_STRINGS[i],a=l=>n[l]??p(i,l),r=document.createElement("div");if(r.className="ribbon-popover dve-equation-gallery",r.setAttribute("role","dialog"),r.setAttribute("aria-label",t.getAttribute("aria-label")??""),r.dataset.equationGallery=e,r.append(K()),e==="builtIn"?dt(r,a,o.choose,t.dataset.equationGallery==="insert-builtIn"):e==="symbols"?ht(r,a,o.choose):lt(r,e,a,o.choose),st(r),!I(t,r,t,"start",()=>o.dismissed?.()??!1))return;let s=r.querySelector('[role="menuitem"]');s&&(s.tabIndex=0),(r.querySelector("select")??s)?.focus({preventScroll:!0})}function pt(t,e,o,i){let n=N(t,"equation");if(!n)return;let a=f(e)!==void 0,r=$(n)&&a;M(t,"equation","contextual",!a),r&&(P(t,"equation"),t.tabButton("equation")?.scrollIntoView?.({block:"nearest",inline:"nearest"}));let s=n.querySelector("[data-equation-ink]");s?.toggleAttribute("data-unavailable",!!i.inkUnavailable);for(let l of n.querySelectorAll("button:not([data-unavailable]), select"))l.disabled=!a||!o||!i.canEdit&&!l.closest("[data-equation-any]");s&&(i.inkUnavailable&&(s.disabled=!0),s.title=i.inkUnavailable??i.inkTitle??s.title);for(let l of n.querySelectorAll("[data-equation-format]"))l.setAttribute("aria-pressed",String(l.dataset.equationFormat===i.format));n.querySelector(".dve-equation-normal-text")?.setAttribute("aria-pressed",String(i.normalText))}var kt=class{constructor(t){this.host=t,this.box=new at({view:()=>t.view(),toolbar:()=>t.toolbar(),locale:()=>t.locale(),format:()=>this.format,setFormat:e=>this.format=e,refresh:()=>this.syncTab()})}host;format="unicode";box;lastPos;handle(t){let e=this.host.view();if(!e)return;let{key:o,value:i=""}=t;if(o==="gallery"){let r=this.host.toolbar()?.querySelector(`[data-equation-gallery="${i}"]`);r&&ct(r,i.replace(/^insert-/,""),{choose:s=>{let l=this.host.toolbar();s.type==="equation"?this.handle(s):l&&q(l,"ribbon-action",s)},dismissed:()=>this.box.attachedAt===void 0?!1:(this.box.input.focus({preventScroll:!0}),!0)});return}if(!e.editable)return;let{box:n}=this,a=n.attachedAt!==void 0&&n.attachedAt===f(e.state);if(o==="ink"){let r=this.host.toolbar(),s=r?.getRootNode();import("./QBTCTC4X.js").then(({openWordInkEquation:l})=>l({host:s instanceof ShadowRoot?s:r??document.body,view:()=>this.host.view(),locale:()=>this.host.locale(),heading:"Ink Equation"}));return}if(o==="new")et(e)!==void 0&&this.sync(!0);else if(o==="builtIn"){let r=a&&n.editable&&!n.inPart&&n.input.value.trim()===""?n.attachedAt:void 0;tt(e,i,r),v(e),this.sync(!0)}else if(o==="convert"){let r=i.endsWith("Linear");i.startsWith("all")?it(e,r):a&&n.setLinear(r),a&&this.sync(!0)}else if(a)if(o==="structure"){let r=Z(i,this.format);r&&n.insert(r)}else o==="symbol"?n.insert(i):o==="normalText"?n.toggleNormalText():o==="format"&&n.setFormat(i==="latex"?"latex":"unicode");else return;this.syncTab()}sync(t=!1){let e=this.host.view(),o=e?f(e.state):void 0,i=e!==void 0&&o!==void 0&&(C(e.state)||o===this.lastPos);this.lastPos=o,e&&o!==void 0?this.box.sync(e,o,t||!i&&e.hasFocus(),i):this.box.detach(),this.syncTab()}syncTab(){let t=this.host.view(),e=this.host.toolbar();t&&e&&pt(e,t.state,t.editable,{format:this.format,normalText:this.box.normalText,canEdit:this.box.editable,inkUnavailable:z()?void 0:p(this.host.locale(),"Ink Equation needs handwriting recognition, which this editor does not have."),inkTitle:p(this.host.locale(),"Ink Equation")})}reset(){this.box.detach(),this.lastPos=void 0}};export{kt as EquationSession,pt as syncEquationTab};
