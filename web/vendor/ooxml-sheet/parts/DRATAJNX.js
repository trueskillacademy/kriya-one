import{g as h,i as o,k as f,l as s,n as d,o as n}from"./Y7QWONCA.js";import{a,b as g,c as m,d as v,g as x}from"./RVD4IDIC.js";import{b as c,e as l,f as p}from"./5C7XULRA.js";var u=class extends n{static formAssociated=!0;static properties={checked:s,disabled:s,value:d};internals;defaultChecked=!1;constructor(){super(),this.checked=!1,this.disabled=!1,this.value="on";try{this.internals=this.attachInternals()}catch{this.internals=void 0}this.addEventListener("click",e=>{o(this.disabled)?e.preventDefault():this.toggle()}),this.addEventListener("keydown",e=>{!(e.key===" "||this.semantics==="switch"&&e.key==="Enter")||o(this.disabled)||(e.preventDefault(),this.toggle())})}connectedCallback(){this.defaultChecked=o(this.checked),super.connectedCallback()}formResetCallback(){this.checked=this.defaultChecked}formDisabledCallback(e){this.disabled=e}toggle(){this.checked=!o(this.checked),this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}))}willUpdate(){let e=o(this.checked),t=o(this.disabled);this.setAttribute("role",this.semantics),this.setAttribute("aria-checked",String(e)),this.setAttribute("aria-disabled",String(t)),this.setAttribute("tabindex",t?"-1":"0"),this.internals?.setFormValue?.(e&&!t?this.value:null)}renderCheck(){return c`<svg
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="m3 8 3.2 3.2L13 4.5"></path>
		</svg>`}};var A=`/* Tokens: --office-checkbox-size, --office-radio-dot-size and their -touch variants. */
:host {
	display: inline-grid;
	box-sizing: border-box;
	width: var(--office-checkbox-size);
	height: var(--office-checkbox-size);
	flex: none;
	place-items: center;
	border: var(--office-border-width) solid var(--office-checkbox-border);
	border-radius: 50%;
	background: var(--office-checkbox-background);
	cursor: pointer;
	vertical-align: middle;
}
:host([checked]) {
	border-color: var(--office-checkbox-accent);
}
:host(:focus-visible) {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
:host([disabled]) {
	opacity: 0.5;
	cursor: not-allowed;
}
.dot {
	display: none;
	width: var(--office-radio-dot-size);
	height: var(--office-radio-dot-size);
	border-radius: 50%;
	background: var(--office-checkbox-accent);
}
:host([checked]) .dot {
	display: block;
}

@media (pointer: coarse), (max-width: 767px) {
	:host {
		width: var(--office-checkbox-size-touch);
		height: var(--office-checkbox-size-touch);
	}
	.dot {
		width: var(--office-radio-dot-size-touch);
		height: var(--office-radio-dot-size-touch);
	}
}
@media (forced-colors: active) {
	:host {
		border-color: CanvasText;
		background: Canvas;
		forced-color-adjust: auto;
	}
	:host([checked]) {
		border-color: Highlight;
	}
	.dot {
		background: Highlight;
	}
	:host([disabled]) {
		border-color: GrayText;
	}
	:host([disabled]) .dot {
		background: GrayText;
	}
	:host(:focus-visible) {
		outline-color: Highlight;
	}
}
`;function y(e,t){let r=e.name;return!r||!t?[e]:[...t.querySelectorAll(e.localName)].filter(i=>i.name===r&&i.form===e.form)}function C(e,t){let r="";for(let i of e.childNodes)i!==t&&(i.nodeType===3?r+=i.textContent??"":i instanceof Element&&!i.localName.includes("-")&&!/^(select|input|textarea)$/u.test(i.localName)&&(r+=C(i,t)));return r}function w(e){let t=e.filter(i=>!o(i.disabled)),r=t.find(i=>o(i.checked))??t[0];for(let i of e)i.tabIndex=i===r?0:-1}var T=class extends n{static formAssociated=!0;static styles=f(A);static properties={checked:s,disabled:s,value:d,name:{type:String,reflect:!0}};internals;defaultChecked=!1;scope=null;autoNamed=!1;constructor(){super(),this.checked=!1,this.disabled=!1,this.value="on",this.name="";try{this.internals=this.attachInternals()}catch{this.internals=void 0}this.addEventListener("click",e=>{o(this.disabled)?e.preventDefault():this.select(!0)}),this.addEventListener("keydown",e=>this.onKey(e)),this.addEventListener("focus",()=>this.syncName())}get form(){return this.internals?.form??null}connectedCallback(){this.defaultChecked=o(this.checked);let e=this.getRootNode();this.scope=e instanceof Document||e instanceof ShadowRoot?e:null,super.connectedCallback(),this.syncName()}disconnectedCallback(){super.disconnectedCallback(),this.scope&&w(y(this,this.scope).filter(e=>e!==this))}formResetCallback(){this.checked=this.defaultChecked}formDisabledCallback(e){this.disabled=e}select(e){o(this.checked)||(this.checked=!0,e&&(this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}))))}syncName(){if(this.hasAttribute("aria-labelledby")||this.hasAttribute("aria-label")&&!this.autoNamed)return;let e=this.closest("label")??this.internals?.labels?.[0],t=e?C(e,this).replace(/\s+/gu," ").trim():"";t&&(this.autoNamed=!0,this.setAttribute("aria-label",t))}peers(){return y(this,this.scope??this.getRootNode())}onKey(e){if(o(this.disabled)||e.ctrlKey||e.metaKey||e.altKey)return;if(e.key===" "){e.preventDefault(),this.select(!0);return}let t=this.peers().filter(E=>!o(E.disabled)),r=t.indexOf(this),i=t.length-1,b=e.key==="ArrowRight"||e.key==="ArrowDown"?(r+1)%t.length:e.key==="ArrowLeft"||e.key==="ArrowUp"?(r+i)%t.length:e.key==="Home"?0:e.key==="End"?i:-1;if(b<0||r<0)return;e.preventDefault(),e.stopPropagation();let k=t[b];k.select(!0),k.focus()}willUpdate(){let e=o(this.checked),t=o(this.disabled);if(this.setAttribute("role","radio"),this.setAttribute("aria-checked",String(e)),this.setAttribute("aria-disabled",String(t)),this.internals?.setFormValue?.(e&&!t?this.value:null),this.isConnected){if(this.scope=this.getRootNode(),e)for(let r of this.peers())r!==this&&o(r.checked)&&(r.checked=!1);w(this.peers())}else this.setAttribute("tabindex",t?"-1":"0")}render(){return c`<span class="dot"></span>`}},I=h("office-ui-radio",()=>T),z=`:host {
	display: inline-grid;
	box-sizing: border-box;
	width: var(--office-checkbox-size);
	height: var(--office-checkbox-size);
	flex: none;
	place-items: center;
	border: var(--office-border-width) solid var(--office-checkbox-border);
	border-radius: var(--office-checkbox-radius);
	background: var(--office-checkbox-background);
	color: var(--office-checkbox-accent-foreground);
	cursor: pointer;
	vertical-align: middle;
}
:host([checked]),
:host([indeterminate]) {
	border-color: var(--office-checkbox-accent);
	background: var(--office-checkbox-accent);
}
:host(:focus-visible) {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
:host([disabled]) {
	opacity: 0.5;
	cursor: not-allowed;
}
svg {
	display: none;
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
}
:host([checked]:not([indeterminate])) svg {
	display: block;
}
:host([indeterminate])::after {
	content: '';
	width: 50%;
	height: calc(2 * var(--office-border-width));
	background: currentColor;
}

@media (pointer: coarse), (max-width: 767px) {
	:host {
		width: var(--office-checkbox-size-touch);
		height: var(--office-checkbox-size-touch);
	}
	svg {
		width: var(--office-icon-size-md);
		height: var(--office-icon-size-md);
	}
}
@media (forced-colors: active) {
	:host {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
		forced-color-adjust: auto;
	}
	:host([checked]),
	:host([indeterminate]) {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,R=class extends u{static styles=f(z);static properties={...u.properties,indeterminate:s};semantics="checkbox";constructor(){super(),this.indeterminate=!1}formResetCallback(){super.formResetCallback(),this.indeterminate=!1}toggle(){this.indeterminate=!1,super.toggle()}willUpdate(){super.willUpdate(),o(this.indeterminate)&&this.setAttribute("aria-checked","mixed")}render(){return this.renderCheck()}},B=h("office-ui-checkbox",()=>R),H=`.office-range-control {
	accent-color: var(--office-accent);
}
.office-range-control:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
.office-range-control:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
`;function P(e){return c`<input
		class="office-range-control"
		type="range"
		aria-label=${e.label}
		aria-valuetext=${e.valueText}
		min=${e.min}
		max=${e.max}
		step=${e.step??1}
		.value=${String(e.value)}
		?disabled=${e.disabled}
		@input=${t=>{e.disabled||e.onInput(t.target.valueAsNumber)}}
		@change=${()=>{e.disabled||e.onChange()}}
	/>`}var Y=g(class extends m{constructor(e){if(super(e),e.type!==a.PROPERTY&&e.type!==a.ATTRIBUTE&&e.type!==a.BOOLEAN_ATTRIBUTE)throw Error("The `live` directive is not allowed on child or event bindings");if(!v(e))throw Error("`live` bindings can only contain a single expression")}render(e){return e}update(e,[t]){if(t===l||t===p)return t;let r=e.element,i=e.name;if(e.type===a.PROPERTY){if(t===r[i])return l}else if(e.type===a.BOOLEAN_ATTRIBUTE){if(!!t===r.hasAttribute(i))return l}else if(e.type===a.ATTRIBUTE&&r.getAttribute(i)===t+"")return l;return x(e),t}});export{u as a,I as b,B as c,H as d,P as e,Y as f};
