import{a as D}from"./JPPLAVPK.js";import{a as W}from"./RBOX3JSQ.js";import"./BHAINUWK.js";import"./5YAPW66M.js";import"./ZR44OTUP.js";import"./MSTVW7DE.js";import"./LPJIIYT3.js";import"./NKAFEPPL.js";import"./KV4A6MF2.js";import"./SI62SLSB.js";import"./FP2QPGEV.js";import"./S42BV5D4.js";import"./L4NCPO5M.js";import"./E5RQQY7P.js";import"./3L35JCJT.js";import"./FEBOIFYL.js";import"./Y7JG5TWK.js";import"./TXVN37VY.js";import"./WAYEBWCM.js";import{a as O,b as E}from"./7EF7TCKR.js";import"./XQ324I4E.js";import"./CI53Y46J.js";import{h as P,l as H}from"./LQT7J3TJ.js";import{g as R}from"./2BM6P2OY.js";import"./5TS5OXTT.js";import"./RU4CZU7U.js";import{b as I}from"./B6LLMZPT.js";import{a as S}from"./4GV2AGQD.js";import"./W6QK4MU5.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import"./7HGMCL2U.js";import{b as K,c as N}from"./RVD4IDIC.js";import{b,e as A,f as h}from"./5C7XULRA.js";import"./VLHGUYIN.js";import"./M5ASCKRP.js";import"./3WQRGNBA.js";import"./KRM4QATO.js";import"./3SNILYA3.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./DFGVOFOQ.js";import"./GTXINLME.js";var re={},M=K(class extends N{constructor(){super(...arguments),this.ot=re}render(e,t){return t()}update(e,[t,r]){if(Array.isArray(t)){if(Array.isArray(this.ot)&&this.ot.length===t.length&&t.every((o,i)=>o===this.ot[i]))return A}else if(this.ot===t)return A;return this.ot=Array.isArray(t)?Array.from(t):t,this.render(t,r)}});var Y=({site:e,item:t})=>t.orientation===-1?e.width>e.height:t.orientation===1,k=({left:e,top:t,width:r,height:o})=>I({left:`${e}pt`,top:`${t}pt`,width:`${r}pt`,height:`${o}pt`});function oe(e){let{site:t,item:r,index:o,disabled:i,label:a,act:l}=e,s=()=>l({kind:"press"}),c=k(t),p=r.controlTipText||h,n=r.tabStop?h:"-1",f=r.caption||a;switch(r.kind){case"Label":return b`<span
				class="label"
				style=${c}
				title=${p}
				aria-disabled=${String(i)}
				>${r.caption}</span
			>`;case"TextBox":return r.multiLine?ie(e):j(e);case"CommandButton":case"ToggleButton":{let d=r.kind==="ToggleButton"?String(r.value??"mixed"):h;return b`<button
				type="button"
				data-control=${o}
				style=${c}
				title=${p}
				tabindex=${n}
				?disabled=${i}
				aria-label=${f}
				aria-pressed=${d}
				@click=${s}
				>${r.caption}</button
			>`}case"CheckBox":case"OptionButton":return b`<label style=${c} title=${p}
				><input
					type=${r.kind==="CheckBox"?"checkbox":"radio"}
					name=${r.kind==="CheckBox"?h:`group-${e.group}`}
					data-control=${o}
					tabindex=${n}
					aria-label=${f}
					?disabled=${i}
					.checked=${S(r.value===!0)}
					.indeterminate=${r.value===null}
					@change=${s}
				/>${r.caption}</label
			>`;case"ListBox":return r.multiSelect===1?ne(e):V(e);case"ComboBox":return r.style===2?V(e):b`${j(e)}${ae(e)}`;case"SpinButton":return de(e);case"ScrollBar":return ue(e)}}function j({site:e,item:t,index:r,disabled:o,label:i,pending:a,type:l}){let s=t.kind==="ComboBox",c=a??String(t.value),p=s&&t.matchRequired&&c!==""&&t.listIndex<0;return b`<input
		type="text"
		data-control=${r}
		list=${s?`rows-${r}`:h}
		aria-label=${i}
		aria-invalid=${p?"true":h}
		style=${k(e)}
		title=${t.controlTipText||h}
		tabindex=${t.tabStop?h:"-1"}
		?disabled=${o}
		maxlength=${t.maxLength||32767}
		autocomplete="off"
		spellcheck="false"
		.value=${S(c)}
		@input=${n=>l(n.currentTarget.value)}
	/>`}var L=e=>e.replace(/\r\n?|\n/g,`\r
`).length;function ie({site:e,item:t,index:r,disabled:o,label:i,pending:a,current:l,type:s}){let c=p=>{let n=p.currentTarget,f=l(),d=Math.max(f.item.maxLength||32767,L(f.pending??String(f.item.value)));if(L(n.value)>d){if(p.isComposing)return;let{value:m,selectionEnd:x}=n,$=x;for(let g=L(m)-d;$>0&&g>0;$--)g-=m[$-1]===`
`?2:1;n.setRangeText("",$,x,"end")}s(n.value)};return b`<textarea
		data-control=${r}
		aria-label=${i}
		style=${k(e)}
		title=${t.controlTipText||h}
		tabindex=${t.tabStop?h:"-1"}
		wrap=${t.wordWrap?"soft":"off"}
		?disabled=${o}
		autocomplete="off"
		spellcheck="false"
		.value=${S((a??String(t.value)).replace(/\r\n?/g,`
`))}
		@input=${c}
		@compositionend=${c}
	></textarea>`}function F(e,t){e.ownerDocument.execCommand?.("insertText",!1,t)||(e.setRangeText(t,e.selectionStart,e.selectionEnd,"end"),e.dispatchEvent(new Event("input",{bubbles:!0})))}function ae({item:e,index:t}){return b`<datalist id=${`rows-${t}`}
		>${M([e.list],()=>e.list.map(r=>b`<option value=${r}></option>`))}</datalist
	>`}function V({site:e,item:t,index:r,disabled:o,label:i,current:a,pick:l}){let s=t.kind==="ComboBox",c=n=>{let{selectedOptions:f}=n.currentTarget,d=Array.from(f,m=>m.index-Number(s));l(d.filter(m=>m>=0))},p=n=>{let{list:f,listIndex:d,matchEntry:m,multiSelect:x,selected:$}=a().item;if(!J(n)||n.key===" "&&(x||m!==1||!X(n)))return;n.preventDefault();let g=Q(n,{list:f,listIndex:d},m);g!==void 0&&(x?(g!==d||$.length!==1||$[0]!==g)&&l([g],g):g!==d&&l([g]))};return b`<select
		data-control=${r}
		aria-label=${i}
		style=${k(e)}
		title=${t.controlTipText||h}
		tabindex=${t.tabStop?h:"-1"}
		size=${s?h:2}
		?multiple=${t.multiSelect!==0}
		?disabled=${o}
		@change=${c}
		@keydown=${p}
		>${s?b`<option hidden>${t.value}</option>`:h}${M([t.list],()=>t.list.map(n=>b`<option>${n}</option>`))}</select
	>`}var le=1e3,G=new WeakMap;function X({currentTarget:e,timeStamp:t}){let r=G.get(e);return r&&t-r.at<le?r.text:void 0}var J=e=>!(e.ctrlKey||e.altKey||e.metaKey||e.isComposing)&&Array.from(e.key).length===1;function Q(e,{list:t,listIndex:r},o){let{key:i,currentTarget:a,timeStamp:l}=e;if(o===2||!J(e))return;let s=i,c=r+1;o===1&&(s=(X(e)??"")+i,G.set(a,{text:s,at:l}),c=0),s=s.toLowerCase();for(let p=0;p<t.length;p++){let n=(c+p)%t.length;if(t[n].toLowerCase().startsWith(s))return n}}function ne({site:e,item:t,index:r,disabled:o,label:i,current:a,pick:l}){let s=n=>{let{selected:f}=a().item,d=f.includes(n)?f.filter(m=>m!==n):[...f,n];l(d.sort((m,x)=>m-x),n)},c=n=>{let f=n.target.closest("[data-row]")?.dataset.row;f!==void 0&&!o&&s(Number(f))},p=n=>{let{list:f,listIndex:d,matchEntry:m,selected:x}=a().item,$=Math.max(d,0),g=f.length-1;if(o||g<0)return;let v=Math.max(1,Math.floor(e.height/15)-1),T={ArrowUp:$-1,ArrowDown:d+1,PageUp:$-v,PageDown:$+v,Home:0,End:g};if(n.key===" ")s($);else if(Object.hasOwn(T,n.key))l(x,Math.min(g,Math.max(0,T[n.key])));else{let B=Q(n,{list:f,listIndex:d},m);if(B===void 0)return;l(x,B)}n.preventDefault()};return b`<div
		class="rows"
		role="listbox"
		aria-multiselectable="true"
		data-control=${r}
		style=${k(e)}
		title=${t.controlTipText||h}
		tabindex=${o?h:t.tabStop?"0":"-1"}
		aria-label=${i}
		aria-disabled=${String(o)}
		aria-activedescendant=${t.listIndex<0?h:`row-${r}-${t.listIndex}`}
		@click=${c}
		@keydown=${p}
		>${M([t.list],()=>t.list.map((n,f)=>b`<div
							role="option"
							id=${`row-${r}-${f}`}
							data-row=${f}
							aria-selected="false"
							>${n}</div
						>`))}</div
	>`}var _=new WeakMap;function se(e,{selected:t,listIndex:r}){let o=_.get(e)??{selected:[],listIndex:-1};if(_.set(e,{selected:t,listIndex:r}),o.listIndex!==r&&(e.children[o.listIndex]?.classList.remove("active"),e.children[r]?.classList.add("active")),o.selected===t)return;let[i,a]=[new Set(o.selected),new Set(t)];for(let l of i)a.has(l)||e.children[l]?.setAttribute("aria-selected","false");for(let l of a)i.has(l)||e.children[l]?.setAttribute("aria-selected","true")}function ce(e,t){for(let r of e.querySelectorAll(".rows")){let o=t[Number(r.dataset.control)];o&&se(r,o)}for(let r of e.querySelectorAll("select")){let o=t[Number(r.dataset.control)];if(o)if(o.multiSelect){let i=new Set(o.selected);for(let{index:a}of r.options){let l=r.options[a];l.selected!==i.has(a)&&(l.selected=i.has(a))}}else{let i=o.listIndex+ +(o.kind==="ComboBox");r.selectedIndex!==i&&(r.selectedIndex=i)}}}function de(e){let{site:t,item:r,index:o,disabled:i,label:a,act:l}=e,s=Y(e),c=d=>l({kind:"spin",up:d}),p=d=>{let m=d.key==="ArrowUp"||d.key==="ArrowRight";i||!m&&d.key!=="ArrowDown"&&d.key!=="ArrowLeft"||(d.preventDefault(),c(m))},n=d=>{d.preventDefault(),i||d.currentTarget.parentElement?.focus()},f=d=>b`<button
			type="button"
			tabindex="-1"
			aria-hidden="true"
			?disabled=${i}
			@mousedown=${n}
			@click=${()=>c(d)}
			>${s?d?"\u25B8":"\u25C2":d?"\u25B4":"\u25BE"}</button
		>`;return b`<div
		class=${s?"spin across":"spin"}
		role="spinbutton"
		data-control=${o}
		style=${k(t)}
		title=${r.controlTipText||h}
		tabindex=${i?h:r.tabStop?"0":"-1"}
		aria-label=${a}
		aria-disabled=${String(i)}
		aria-valuenow=${r.value}
		aria-valuemin=${Math.min(r.min,r.max)}
		aria-valuemax=${Math.max(r.min,r.max)}
		@keydown=${p}
		>${f(!s)}${f(s)}</div
	>`}var C=new WeakSet,z=16;function ue(e){let{site:t,item:r,index:o,disabled:i,label:a,scroll:l}=e,s=Math.abs(r.max-r.min),c=u=>r.min+(r.max<r.min?-u:u),p=({item:{value:u,min:y},pending:w})=>w===void 0?Math.abs(Number(u)-y):Number(w),n=p(e),f=u=>{let y=p(e.current()),w=Math.max(0,Math.min(s,y+u));w!==y&&l(c(w),!0)},d={ArrowUp:-r.smallChange,ArrowLeft:-r.smallChange,ArrowDown:r.smallChange,ArrowRight:r.smallChange,PageUp:-r.largeChange,PageDown:r.largeChange,Home:-s,End:s},m=u=>{Object.hasOwn(d,u.key)&&(u.preventDefault(),f(d[u.key]))},x=Y(e),$=u=>{C.delete(u.currentTarget),l(c(Number(u.currentTarget.value)),!0)},g=u=>{C.has(u.currentTarget)&&l(c(Number(u.currentTarget.value)),!1)},v=u=>{C.has(u.currentTarget)&&$(u)},T=u=>{let y=u.currentTarget.getBoundingClientRect(),[w,ee]=x?[u.clientX-y.left,y.width]:[u.clientY-y.top,y.height],te=p(e.current()),q=z/2+(s?te/s:0)*(ee-z);return Math.abs(w-q)<=z/2+2?0:Math.sign(w-q)},B=u=>{i||u.button||(T(u)?C.delete(u.currentTarget):C.add(u.currentTarget))},Z=u=>{let y=T(u);i||u.button||!y||(u.preventDefault(),u.currentTarget.focus(),f(y*r.largeChange))};return b`<input
		type="range"
		class=${x?"scroll":"scroll upright"}
		data-control=${o}
		style=${k(t)}
		title=${r.controlTipText||h}
		tabindex=${r.tabStop?h:"-1"}
		aria-label=${a}
		aria-orientation=${x?"horizontal":"vertical"}
		aria-valuetext=${c(n)}
		?disabled=${i}
		min="0"
		max=${s}
		step="1"
		.value=${S(String(n))}
		@pointerdown=${B}
		@pointercancel=${v}
		@mousedown=${Z}
		@blur=${v}
		@input=${g}
		@change=${$}
		@keydown=${m}
	/>`}var fe=`:host {
	display: contents;
}
dialog {
	position: fixed;
	inset: 0;
	z-index: calc(var(--office-z-popover) + 150);
	width: max-content;
	min-width: min(14rem, calc(100vw - var(--office-space-6)));
	max-width: calc(100vw - var(--office-space-6));
	max-height: var(--office-dialog-max-height);
	box-sizing: border-box;
	padding: 0;
	margin: auto;
	overflow: hidden;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-lg);
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--office-shadow-lg);
	font: var(--office-font-size) / 1.3 var(--office-font);
}
dialog[open] {
	display: flex;
	flex-direction: column;
}
dialog::backdrop {
	background: var(--office-overlay);
}
header {
	display: flex;
	gap: var(--office-space-4);
	align-items: center;
	justify-content: space-between;
	padding: var(--office-space-3) var(--office-space-3) var(--office-space-3) var(--office-space-5);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
header div {
	min-width: 0;
}
#kind {
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
}
h2 {
	margin: 0;
	font-weight: 600;
	font-size: var(--office-font-size-lg);
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	max-width: min(22rem, 55vw);
}
.viewport {
	overflow: auto;
}
.body {
	position: relative;
	overflow: hidden;
}
.body > * {
	position: absolute;
	box-sizing: border-box;
	overflow: hidden;
}
button,
input,
textarea,
select,
.rows,
.spin {
	box-sizing: border-box;
	margin: 0;
	font: inherit;
	color: var(--office-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
}
input[type='text'],
textarea,
.rows,
select {
	background: var(--office-background);
	padding-inline: var(--office-space-2);
}
textarea {
	resize: none;
	overflow: auto;
}
label {
	display: flex;
	gap: var(--office-space-2);
	align-items: center;
}
input:is([type='checkbox'], [type='radio'], [type='range']) {
	accent-color: var(--office-accent);
}
input[type='text'][aria-invalid='true'] {
	border-color: var(--office-danger);
}
button[aria-pressed='true'] {
	background: var(--office-selected);
	border-color: var(--office-accent);
}
button[aria-pressed='mixed'] {
	border-style: dashed;
}
.rows {
	overflow-y: auto;
	cursor: default;
	user-select: none;
}
.rows > div {
	min-height: 1.3em;
	white-space: pre;
}
.rows > [aria-selected='true'] {
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.rows:focus-visible > .active {
	outline: 1px dotted currentColor;
}
.spin {
	display: flex;
	flex-direction: column;
	background: var(--office-surface);
}
.spin.across {
	flex-direction: row;
}
.spin button {
	flex: 1;
	min-width: 0;
	min-height: 0;
	padding: 0;
	border: 0;
	line-height: 1;
}
.scroll {
	border: 0;
}
/* Min is at the top. */
.upright {
	writing-mode: vertical-lr;
	direction: ltr;
}
button {
	background: var(--office-surface);
	cursor: pointer;
}
button:hover:enabled {
	background: var(--office-selected);
}
.close {
	flex: none;
	width: var(--office-control-height-lg);
	height: var(--office-control-height-lg);
	font-size: var(--office-font-size-lg);
	border-color: transparent;
	background: transparent;
}
:disabled,
[aria-disabled='true'] {
	opacity: 0.65;
	cursor: default;
}
:is(button, input, textarea, select, .rows, .spin):focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (forced-colors: active) {
	/* \`!important\` because the hover rule of a button outranks its pressed state. */
	button[aria-pressed='true'],
	.rows > [aria-selected='true'] {
		forced-color-adjust: none;
		background: Highlight !important;
		color: HighlightText !important;
	}
}
`;function U(e){return O(e).filter(t=>t.tabIndex<0?!1:!(t instanceof HTMLInputElement)||t.type!=="radio"||t.checked?!0:!e.querySelector(`input[name="${t.name}"]:checked`))}var pe=class extends H{static syncUpdates=!1;static styles=P(fe);static properties={design:{attribute:!1},model:{attribute:!1},locale:{type:String},action:{attribute:!1}};#i=null;#e=new Map;#t=new Map;#r=new Map;#c=0;#a=0;constructor(){super(),this.design=null,this.model=null,this.locale="",this.action=null}connectedCallback(){let e=E(this.ownerDocument);this.#i=e instanceof HTMLElement?e:null,super.connectedCallback()}disconnectedCallback(){this.#e.clear(),this.#t.clear(),this.#r.clear(),super.disconnectedCallback(),this.#i?.isConnected&&this.#i.focus(),this.#i=null}async scheduleUpdate(){this.#a>8&&await new Promise(t=>setTimeout(t,Math.min(500,this.#a*4)));let e=performance.now();super.scheduleUpdate(),this.#a=performance.now()-e}updated(){if(!this.isConnected)return;let e=this.renderRoot.querySelector("dialog");if(!e)return;ce(e,this.model?.controls.map(a=>this.#n(a))??[]),!e.open&&(this.model?.modal&&e.showModal?e.showModal():e.show?e.show():e.open=!0,(U(e.querySelector(".body"))[0]??e.querySelector("button"))?.focus());let t=this.renderRoot.activeElement?.getAttribute("aria-activedescendant");t&&this.renderRoot.getElementById(t)?.scrollIntoView?.({block:"nearest"});let{focus:r,controls:o}=this.model??{};if(!r||!o||r.request===this.#c)return;this.#c=r.request;let i=o.findIndex(a=>a.name===r.name);e.querySelector(`[data-control="${i}"]`)?.focus()}#l(e){e.preventDefault(),e.stopPropagation(),this.action?.({kind:"hide"})}#d(e,t){let r=t.target,o=r.closest("[data-control]")?.dataset.control,i=o&&this.design?.controls[Number(o)]?.kind;if(e==="default"&&(!i||i==="CommandButton"||r.matches("select:not([size])")))return!1;let a=this.design?.controls.findIndex(s=>s[e])??-1,l=this.model?.controls[a];return!l?.visible||!l.enabled||!this.model?.enabled?!1:(t.preventDefault(),this.#o(l.name,{kind:"press"}),!0)}#u(e){let t=e.target;if(!(t instanceof HTMLTextAreaElement))return!1;let r=this.model?.controls[Number(t.dataset.control)],{key:o,ctrlKey:i,shiftKey:a,altKey:l,metaKey:s}=e;if(o==="Enter"){if(!i)return!!r?.enterKeyBehavior;F(t,`
`)}else{if(!r?.tabKeyBehavior||i||a||l||s)return!1;F(t,"	")}return e.preventDefault(),!0}#f(e){let t=e.target;if(this.design?.controls[Number(t.dataset.control??-1)]?.kind!=="TextBox"||(e.preventDefault(),e.ctrlKey))return;let r=U(this.renderRoot.querySelector(".body"));r[(r.indexOf(t)+1)%r.length]?.focus()}#p(e){if(e.stopPropagation(),e.isComposing||e.defaultPrevented)return;if(e.key==="Escape"&&!this.#d("cancel",e)&&this.#l(e),e.key==="Enter"||e.key==="Tab"){if(this.#u(e))return;e.key==="Enter"&&!this.#d("default",e)&&this.#f(e)}if(e.key!=="Tab"||!this.model?.modal)return;let t=U(e.currentTarget);E(this.ownerDocument)===(e.shiftKey?t[0]:t.at(-1))&&(e.preventDefault(),(e.shiftKey?t.at(-1):t[0])?.focus())}#o(e,t){return this.action?.({kind:"act",name:e,action:t})??Promise.resolve()}async#h(e,t){this.#e.set(e,t);try{await this.#o(e,{kind:"text",value:t})}finally{this.#e.get(e)===t&&this.#s(e)}}async#m(e,t,r,o){this.#e.set(e,t);let i=this.#t.has(e);if(this.#t.set(e,{value:r,done:o}),!i)try{for(let a,l;(l=this.#t.get(e))&&l!==a;a=l)await this.#o(e,{kind:"scroll",...l})}finally{this.#t.delete(e),this.#s(e)}}async#b(e,t,r,o){let i=this.model?.controls.find(s=>s.name===e)?.list;if(!i||!D(i,t))return this.requestUpdate();let a=o===void 0?{rows:r}:{rows:r,active:o},l={list:i,...a};this.#r.set(e,l),this.requestUpdate();try{await this.#o(e,{kind:"select",...a})}finally{this.#r.get(e)===l&&(this.#r.delete(e),this.#s(e))}}#n(e){let t=this.#r.get(e.name);if(!t||!D(e.list,t.list))return e;let{rows:r,active:o=e.listIndex}=t;return e.multiSelect?{...e,selected:r,listIndex:o}:{...e,listIndex:r[0]??-1}}#s(e){this.#e.delete(e),this.isConnected&&this.requestUpdate()}#g(e,t){let{site:r,index:o}=e[t],i=e[t-1],a=i?.site.kind==="Label"&&this.model?.controls[i.index];return a&&a.visible&&a.caption||this.model?.controls[o]?.controlTipText||r.name}#$(e,t){let{site:r,index:o}=e[t],i=this.model.controls,a=this.#n(i[o]);if(!a.visible)return h;let{name:l,groupName:s}=a;return oe({site:r,item:a,index:o,label:this.#g(e,t),group:i.findIndex(c=>c.kind==="OptionButton"&&c.groupName.toLowerCase()===s.toLowerCase()),disabled:!this.model?.enabled||!a.enabled,pending:this.#e.get(l),current:()=>({item:this.#n(this.model?.controls[o]??a),pending:this.#e.get(l)}),act:c=>{this.#o(l,c)},pick:(c,p)=>{this.#b(l,a.list,c,p)},type:c=>{this.#h(l,c)},scroll:(c,p)=>{this.#m(l,String(Math.abs(c-a.min)),c,p)}})}render(){let{design:e,model:t}=this;if(!e||!t?.visible)return h;let r=W(this.locale),o=e.controls.map((i,a)=>({site:i,index:a}));return o.sort((i,a)=>(i.site.tabIndex??32768)-(a.site.tabIndex??32768)),b`<dialog
			aria-labelledby="kind caption"
			aria-modal=${String(t.modal)}
			@cancel=${this.#l}
			@keydown=${this.#p}
		>
			<header>
				<div>
					<span id="kind">VBA · ${r.kindForm}</span>
					<h2 id="caption"><bdi>${t.caption||t.name}</bdi></h2>
				</div>
				<button
					type="button"
					class="close"
					aria-label=${r.close}
					title=${r.close}
					@click=${this.#l}
					>×</button
				>
			</header>
			<div class="viewport">
				<div
					class="body"
					style=${I({width:e.width+"pt",height:e.height+"pt"})}
				>
					${o.map((i,a)=>this.#$(o,a))}
				</div>
			</div>
		</dialog>`}},Ae=R("office-ui-vba-user-form",()=>pe);export{pe as OfficeUiVbaUserForm,Ae as defineVbaUserForm};
