import{h as s,i,k as a,l as d}from"./LQT7J3TJ.js";import{g as r,i as t}from"./2BM6P2OY.js";import{b as o}from"./5C7XULRA.js";var h=class extends d{static formAssociated=!0;static properties={checked:i,disabled:i,value:a};internals;defaultChecked=!1;constructor(){super(),this.checked=!1,this.disabled=!1,this.value="on";try{this.internals=this.attachInternals()}catch{this.internals=void 0}this.addEventListener("click",e=>{t(this.disabled)?e.preventDefault():this.toggle()}),this.addEventListener("keydown",e=>{!(e.key===" "||this.semantics==="switch"&&e.key==="Enter")||t(this.disabled)||(e.preventDefault(),this.toggle())})}connectedCallback(){this.defaultChecked=t(this.checked),super.connectedCallback()}formResetCallback(){this.checked=this.defaultChecked}formDisabledCallback(e){this.disabled=e}toggle(){this.checked=!t(this.checked),this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}))}willUpdate(){let e=t(this.checked),c=t(this.disabled);this.setAttribute("role",this.semantics),this.setAttribute("aria-checked",String(e)),this.setAttribute("aria-disabled",String(c)),this.setAttribute("tabindex",c?"-1":"0"),this.internals?.setFormValue?.(e&&!c?this.value:null)}renderCheck(){return o`<svg
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="m3 8 3.2 3.2L13 4.5"></path>
		</svg>`}},n=`:host {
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
`,l=class extends h{static styles=s(n);static properties={...h.properties,indeterminate:i};semantics="checkbox";constructor(){super(),this.indeterminate=!1}formResetCallback(){super.formResetCallback(),this.indeterminate=!1}toggle(){this.indeterminate=!1,super.toggle()}willUpdate(){super.willUpdate(),t(this.indeterminate)&&this.setAttribute("aria-checked","mixed")}render(){return this.renderCheck()}},k=r("office-ui-checkbox",()=>l);export{h as a,k as b};
