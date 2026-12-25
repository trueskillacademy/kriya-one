import{a as f,b as m}from"./NT2MI66S.js";import"./4NTTBJ2S.js";import"./4WR3M6MT.js";import{c as b,d as u}from"./AQ64BVS7.js";import{g as k,h as p,k as v,l as x,o as w}from"./Y7QWONCA.js";import"./VDOO5RXB.js";import"./MNSOM234.js";import{b as l,f as c}from"./5C7XULRA.js";import"./Y4KSPCO2.js";import"./CD6FD27Z.js";import"./GTXINLME.js";var S=`/* The Draw tab's pen strip: each pen a tall toggle showing its colour and thickness. */
:host {
	display: inline-block;
	vertical-align: top;
	/* The ribbon's own font, in the strip and its menu. */
	font: inherit;
	color: var(--office-foreground);
}
.strip {
	display: flex;
	align-items: stretch;
	gap: 2px;
	height: var(--office-command-large-height);
}
.pen {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: center;
	box-sizing: border-box;
	width: 28px;
	padding: 2px 2px 8px;
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	cursor: pointer;
}
.pen:hover:not([aria-disabled='true']) {
	background: var(--office-selected);
}
.pen[aria-pressed='true'] {
	background: var(--office-command-active);
	border-color: var(--office-accent);
}
.pen:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.pen[aria-disabled='true'] {
	cursor: default;
	opacity: 0.45;
}
.pen svg,
.thickness span {
	/* A pen's colour is what it draws: keep it in forced colours too. */
	forced-color-adjust: none;
}
.pen svg {
	display: block;
	width: 20px;
	height: 36px;
	overflow: visible;
}
.paper {
	/* Ink colours read against paper in every theme, as on the page they draw on. */
	fill: var(--office-paper);
	stroke: var(--office-control-border);
	stroke-width: 1;
}
.colors {
	display: block;
	margin-top: 8px;
}
.more-input {
	position: absolute;
	width: 1px;
	height: 1px;
	opacity: 0;
	pointer-events: none;
}
.pen .caret {
	position: absolute;
	left: 50%;
	bottom: 1px;
	width: 8px;
	height: 5px;
	translate: -50% 0;
	fill: none;
	stroke: currentColor;
	stroke-width: 1.4;
}
.menu {
	position: fixed;
	z-index: var(--office-z-popover);
	box-sizing: border-box;
	width: 248px;
	max-height: calc(100vh - 16px);
	overflow: auto;
	padding: 8px;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius-md));
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow-lg));
}
.menu[hidden] {
	display: none;
}
.heading {
	margin: 4px 2px 6px;
	font-weight: var(--office-font-weight-bold);
}
.thicknesses {
	display: grid;
	grid-template-columns: repeat(5, 1fr);
	gap: 4px;
}
.thickness,
.remove {
	box-sizing: border-box;
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	cursor: pointer;
}
.thickness {
	display: flex;
	align-items: center;
	justify-content: center;
	height: 32px;
}
.thickness span {
	display: block;
	width: 26px;
	border-radius: var(--office-radius-full);
	background: currentColor;
}
.thickness:hover,
.remove:hover {
	background: var(--office-selected);
}
.thickness[aria-checked='true'] {
	border-color: var(--office-accent);
}
.thickness:focus-visible,
.remove:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
}
.remove {
	display: block;
	width: 100%;
	margin-top: 8px;
	padding: 6px 8px;
	text-align: start;
	border-top-color: var(--office-border);
}
.remove:disabled {
	cursor: default;
	opacity: 0.45;
}
@media (forced-colors: active) {
	.pen[aria-pressed='true'],
	.thickness[aria-checked='true'] {
		border-color: Highlight;
	}
}
`,y=e=>e.kind==="highlighter"?b.highlighter:b.pen;function $(e){return y(e).reduce((t,i)=>Math.abs(u(i)-e.width)<Math.abs(u(t)-e.width)?i:t)}function C(e){return f.map(({value:t,name:i})=>{let o=e.colorNames?.[i]??i;return{name:o,base:{hex:t.toLowerCase(),label:o},variants:[]}})}function E(e){let t=e.currentTarget.closest(".menu")?.querySelector(".more-input");if(t)try{t.showPicker()}catch{t.click()}}function L(e){let t=e.currentTarget;if(e.key==="Tab"){let a=[t.querySelector('.thickness[tabindex="0"]'),t.querySelector("office-ui-color-grid"),t.querySelector(".remove:not(:disabled)")].filter(d=>!!d),n=t.getRootNode(),h=a.findIndex(d=>d===n.activeElement),g=a[(h+(e.shiftKey?-1:1)+a.length)%a.length];e.preventDefault(),e.stopPropagation(),g?.focus();return}let i=[...t.querySelectorAll(".thickness")],o=i.indexOf(e.target),r={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[e.key];if(o<0||!r)return;e.preventDefault(),e.stopPropagation();let s=i[(o+r+i.length)%i.length];s?.click(),t.querySelector(`.thickness[data-mm="${s?.dataset.mm}"]`)?.focus()}function M(e){let{labels:t,pen:i}=e,o=$(i);return l`<div class="menu" role="dialog" aria-label=${e.name} @keydown=${L}
		><div class="heading" id="thickness">${t.thickness}</div
		><div class="thicknesses" role="radiogroup" aria-labelledby="thickness"
			>${y(i).map(r=>{let s=u(r),a=o===r,n=`${e.mm(r)} mm`;return l`<button
					type="button"
					class="thickness"
					role="radio"
					data-mm=${r}
					tabindex=${a?"0":"-1"}
					aria-checked=${String(a)}
					aria-label=${n}
					title=${n}
					@click=${()=>e.change({width:s})}
					><span style=${`height:${Math.max(1,Math.min(14,s))}px;color:${i.color}`}></span
				></button>`})}</div
		><office-ui-color-grid
			class="colors"
			.palette=${C(t)}
			.value=${i.color.toLowerCase()}
			label=${t.colors}
			theme-heading=${t.colors}
			standard-heading=${t.standardColors??"Standard Colors"}
			more-label=${t.moreColors}
			@office-color-pick=${r=>e.change({color:r.detail.color.toUpperCase()})}
			@office-color-more=${E}
		></office-ui-color-grid
		><input
			class="more-input"
			type="color"
			tabindex="-1"
			aria-hidden="true"
			.value=${i.color.toLowerCase()}
			@change=${r=>e.change({color:r.target.value.toUpperCase()})}
		/><button
			type="button"
			class="remove"
			?disabled=${!e.removable}
			@click=${()=>e.remove()}
			>${t.remove}</button
		></div
	>`}var N=/^#[\da-f]{6}$/iu,R=class extends w{static styles=v(S);static properties={pens:{attribute:!1},selected:{type:Number},disabled:{...x,reflect:!0},disabledReason:{type:String,attribute:"disabled-reason"},labels:{attribute:!1}};#e=-1;#r=0;#i=!1;#t=-1;#o=!1;#s=e=>{e.composedPath().includes(this)||this.close()};#a=e=>{e.key!=="Escape"||this.#e<0||(e.preventDefault(),e.stopPropagation(),this.#p())};#h=e=>{let t=e.relatedTarget;this.#e<0||!(t instanceof Node)||t!==this&&!this.contains(t)&&!this.renderRoot.contains(t)&&this.close()};constructor(){super(),this.pens=[],this.selected=-1,this.disabled=!1,this.disabledReason="",this.labels=m,this.addEventListener("focusout",this.#h)}#p(){let e=this.#e;this.close(),this.renderRoot.querySelector(`.pen[data-index="${e}"]`)?.focus()}#n(e){try{return new Intl.NumberFormat(this.labels.locale).format(e)}catch{return String(e)}}disconnectedCallback(){super.disconnectedCallback(),this.close()}close(){this.#e<0||(this.#e=-1,this.#l(!1),this.requestUpdate())}#l(e){if(e===this.#o)return;this.#o=e;let t=this.ownerDocument;e?(t.addEventListener("pointerdown",this.#s,!0),t.addEventListener("keydown",this.#a,!0)):(t.removeEventListener("pointerdown",this.#s,!0),t.removeEventListener("keydown",this.#a,!0))}#c(e){let t=this.labels,i=t.colorNames?.[f.find(o=>o.value===e.color.toUpperCase())?.name??""];return t.pen.replace("{kind}",t.kinds[e.kind]??e.kind).replace("{size}",this.#n($(e))).replace("{color}",i??e.color.toUpperCase())}#d(e){this.disabled||(e===this.selected?(this.#e=this.#e===e?-1:e,this.#i=this.#e>=0,this.#l(this.#e>=0),this.requestUpdate()):this.close(),p(this,"office-ink-pen-select",{index:e}))}#u(e){let t=this.#e;t<0||p(this,"office-ink-pen-change",{index:t,...e})}updated(){if(this.#t>=0){let d=this.renderRoot.querySelector(`.pen[data-index="${this.#t}"]`);this.#t=-1,d?.focus()}let e=this.renderRoot.querySelector(".menu");e&&this.#i&&(this.#i=!1,queueMicrotask(()=>e.querySelector('.thickness[tabindex="0"]')?.focus()));let t=this.renderRoot.querySelector(`.pen[data-index="${this.#e}"]`);if(!e||!t||this.#e<0)return;let i=this.ownerDocument.defaultView,o=i?.innerWidth??1024,r=i?.innerHeight??768,s=t.getBoundingClientRect(),a=e.getBoundingClientRect(),n=Math.max(8,Math.min(s.left,o-a.width-8)),h=s.bottom+4,g=h+a.height<=r-8?h:Math.max(8,s.top-a.height-4);e.style.left=`${n}px`,e.style.top=`${g}px`}#f(e){let t=N.test(e.color)?e.color:"#000000",i=Math.max(1.5,Math.min(10,e.width)),o=e.kind==="highlighter"?.5:e.kind==="pencil"?.75:1;return l`<svg viewBox="0 0 22 40" aria-hidden="true">
			<rect class="paper" x="0.5" y="0.5" width="21" height="39" rx="3"></rect>
			<path
				d="M11 6C3 12 19 18 11 24S5 32 11 35"
				fill="none"
				stroke=${t}
				stroke-width=${i}
				stroke-opacity=${o}
				stroke-linecap=${e.kind==="highlighter"?"butt":"round"}
			></path>
		</svg>`}#g(e){let t=[...this.renderRoot.querySelectorAll(".pen")],i=t.indexOf(e.target);if(i<0)return;if(e.key==="ArrowDown"&&i===this.selected&&this.#e<0){e.preventDefault(),this.#d(i);return}let o=e.key==="ArrowRight"?1:e.key==="ArrowLeft"?-1:0,r=e.key==="Home"?0:e.key==="End"?t.length-1:i+o;!o&&e.key!=="Home"&&e.key!=="End"||r<0||r>=t.length||(e.preventDefault(),e.stopPropagation(),this.#r=r,this.requestUpdate(),t[r]?.focus())}render(){let e=this.labels,t=this.pens[this.#e],i=this.disabled?this.disabledReason:"";return l`<div class="strip" role="group" aria-label=${e.group}
				>${this.pens.map((o,r)=>{let s=this.#c(o),a=this.selected>=0?this.selected:Math.min(this.#r,this.pens.length-1);return l`<button
						type="button"
						class="pen"
						data-index=${r}
						tabindex=${r===a?"0":"-1"}
						@keydown=${n=>this.#g(n)}
						aria-label=${s}
						title=${i?`${s}: ${i}`:`${s}
${e.description}`}
						aria-pressed=${String(r===this.selected)}
						aria-haspopup=${r===this.selected?"dialog":c}
						aria-expanded=${r===this.selected?String(this.#e===r):c}
						aria-description=${i||c}
						aria-disabled=${this.disabled?"true":c}
						@click=${()=>this.#d(r)}
						>${this.#f(o)}${r===this.selected?l`<svg class="caret" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4"></path></svg>`:c}</button
					>`})}</div
			>${t?this.#b(t):c}`}#b(e){return M({labels:this.labels,pen:e,name:this.#c(e),mm:t=>this.#n(t),change:t=>this.#u(t),removable:this.pens.length>1,remove:()=>{let t=this.#e;this.close(),this.#t=Math.max(0,Math.min(t,this.pens.length-2)),p(this,"office-ink-pen-remove",{index:t})}})}},D=k("office-ui-ink-pens",()=>R);export{m as DEFAULT_INK_PENS_LABELS,f as INK_PEN_COLORS,R as OfficeUiInkPens,D as defineInkPens,$ as inkPenThicknessMm};
