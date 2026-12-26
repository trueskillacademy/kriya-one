import{e as u}from"./CI53Y46J.js";import{h as m,i as c,l as g}from"./LQT7J3TJ.js";import{g as b,i}from"./2BM6P2OY.js";import{a}from"./ENMIENNU.js";import{b as h,i as v}from"./5C7XULRA.js";var x=`:host {
	display: block;
}
:host([hidden]) {
	display: none;
}
button {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	width: 100%;
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-2-5) 0 var(--office-space-2);
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	font: inherit;
	font-size: var(--office-font-size-sm);
	text-align: start;
	cursor: pointer;
}
button:hover:not(:disabled),
button:focus-visible {
	background: var(--office-surface);
	outline: none;
}
button:disabled {
	cursor: not-allowed;
}
button:disabled:not([aria-describedby]),
button:disabled[aria-describedby] #label,
button:disabled[aria-describedby] .check,
button:disabled[aria-describedby] svg {
	opacity: 0.5;
}
#description {
	display: block;
	max-inline-size: 32ch;
	padding-block-end: var(--office-space-1);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
	white-space: normal;
}
.check {
	width: var(--office-icon-size);
	text-align: center;
}
svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
svg:not([data-painted]) {
	visibility: hidden;
}

@media (forced-colors: active) {
	button:focus-visible {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,k=class extends g{static shadowRootOptions={...v.shadowRootOptions,delegatesFocus:!0};static styles=m(x);static properties={label:{type:String},icon:{type:String},command:{type:String},description:{type:String},checked:{type:String},disabled:c};static get observedAttributes(){return[...super.observedAttributes,"title"]}constructor(){super(),this.label="",this.icon=null,this.command=null,this.description=null,this.checked=null,this.disabled=!1}attributeChangedCallback(d,e,t){super.attributeChangedCallback(d,e,t),d==="title"&&this.requestUpdate()}focus(d){this.renderRoot.querySelector("button")?.focus(d)}onClick(){!i(this.disabled)&&this.command&&this.fire("office-command",{command:this.command})}render(){let d=this.checked!==null,e=d&&this.checked!=="false";return h`
			<button
				type="button"
				tabindex="-1"
				role=${d?"menuitemcheckbox":"menuitem"}
				aria-checked=${a(d?String(e):void 0)}
				aria-labelledby=${a(this.description?"label":void 0)}
				aria-describedby=${a(this.description?"description":void 0)}
				title=${this.getAttribute("title")??""}
				?disabled=${i(this.disabled)}
				@click=${this.onClick}
			>
				<span class="check" aria-hidden="true">${e?"\u2713":""}</span>${u(this.icon)}<span>
					<span id="label">${this.label}</span>${this.description?h`<span id="description">${this.description}</span>`:""}
				</span>
			</button>
		`}},D=b("office-ui-menu-item",()=>k),$=`:host {
	display: inline-flex;
	vertical-align: middle;
}
:host([submenu]) {
	display: flex;
}
:host([submenu]) .wrap {
	width: 100%;
}
:host([submenu]) .main {
	flex: 1;
	justify-content: flex-start;
	padding-left: var(--office-space-6);
}
.wrap {
	display: inline-flex;
	align-items: stretch;
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
}
:host([variant='stacked']) .wrap {
	flex-direction: column;
}
button {
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1);
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-1-5);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
	white-space: nowrap;
}
:host([variant='stacked']) .main {
	flex-direction: column;
	padding: var(--office-space-1) var(--office-space-1-5) 0;
}
/* WCAG 2.5.8: the stacked caret is a minimum-size target. Its face keeps the icon height, as in Office;
   the rest is a clear border that hangs below the control, so nothing moves. */
:host([variant='stacked']) .caret {
	/* The WCAG minimum target is the control height. */
	--_hang: calc(var(--office-control-height) - var(--office-icon-size-md));
	min-height: calc(var(--office-icon-size-md) + var(--_hang));
	margin-bottom: calc(-1 * var(--_hang));
	padding: 0 var(--office-space-1-5) var(--office-space-0);
	border-bottom: var(--_hang) solid transparent;
	background-clip: padding-box;
}
:host([variant='stacked']) .caret:is(:hover, [aria-expanded='true']) {
	background-clip: padding-box;
}
:host([variant='stacked']:not([command])) .main {
	padding-bottom: 0;
}
.wrap:hover:not(.disabled) {
	border-color: var(--office-border);
}
button:hover:not(:disabled) {
	background: var(--office-surface);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
button:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
button[aria-expanded='true'] {
	background: var(--office-surface);
}
.caret svg {
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
}
svg {
	width: var(--office-icon-size-ml);
	height: var(--office-icon-size-ml);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
svg:not([data-painted]) {
	display: none;
}
.panel {
	position: fixed;
	inset: auto;
	margin: 0;
	min-width: var(--office-menu-min-width);
	padding: var(--office-space-1);
	box-sizing: border-box;
	background: var(--office-background);
	color: var(--office-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius));
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow));
}
.panel[hidden] {
	display: none;
}

@media (forced-colors: active) {
	button {
		color: ButtonText;
	}
	button:disabled {
		color: GrayText;
	}
	.panel {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
}
`;function y(d){for(let e=d.parentElement;e;e=e.parentElement)if(e instanceof w)return e}var w=class f extends g{static styles=m($);static properties={label:{type:String},icon:{type:String},command:{type:String,reflect:!0},keyshortcuts:{type:String},disabled:c,mainDisabled:{attribute:"main-disabled",...c},submenu:c,iconOnly:{attribute:"icon-only",...c},open:{state:!0}};outside;static get observedAttributes(){return[...super.observedAttributes,"title"]}constructor(){super(),this.label="",this.icon=null,this.command=null,this.keyshortcuts=null,this.disabled=!1,this.mainDisabled=!1,this.submenu=!1,this.iconOnly=!1,this.open=!1,this.addEventListener("office-command",e=>{e.target!==this&&this.hide(!0)})}attributeChangedCallback(e,t,o){super.attributeChangedCallback(e,t,o),e==="title"&&this.requestUpdate()}disconnectedCallback(){super.disconnectedCallback(),this.hide(!1)}get panel(){return this.renderRoot.querySelector(".panel")}get split(){return this.command!==null}get nativePopover(){return typeof(this.panel??HTMLElement.prototype).showPopover=="function"}items(){return[...this.querySelectorAll("*")].filter(e=>(e instanceof k||e instanceof f&&i(e.submenu)||e.hasAttribute("data-menu-item"))&&!i(e.disabled)&&!e.hidden&&y(e)===this)}focus(e){this.renderRoot.querySelector(this.split&&i(this.mainDisabled)?".caret":".main")?.focus(e)}toggle(){if(i(this.submenu)){this.show(0);return}this.open?this.hide(!0):this.show(0)}show(e){if(i(this.disabled))return;if(this.open){this.items()[e]?.focus();return}this.fire("office-menu-open",{});let t=y(this);for(let n of t?.items()??[])n!==this&&n instanceof f&&n.hide(!1);let o=this.panel,r=this.renderRoot.querySelector(".wrap");if(!o||!r)return;let s=r.getBoundingClientRect();o.style.left=`${Math.round(s.left)}px`,o.style.top=`${Math.round(s.bottom+2)}px`,o.hasAttribute("popover")?o.showPopover?.():(this.outside=n=>{n.composedPath().includes(this)||this.hide(!1)},this.ownerDocument.addEventListener("pointerdown",this.outside,!0)),this.open=!0,this.place(o,s),this.items()[e]?.focus()}place(e,t){let o=this.ownerDocument.defaultView,r=e.offsetWidth,s=e.offsetHeight;if(!o||!r)return;let n=o.innerWidth-r-4;if(i(this.submenu)){e.style.left=`${Math.round(Math.max(4,Math.min(t.right+2+r>o.innerWidth?t.left-r-2:t.right+2,Math.max(4,n))))}px`,e.style.top=`${Math.round(Math.max(4,Math.min(t.top,o.innerHeight-s-4)))}px`;return}let l=t.left>n?Math.max(4,t.right-r):t.left,p=t.bottom+2+s>o.innerHeight&&t.top-s-2>0?t.top-s-2:t.bottom+2;e.style.left=`${Math.round(Math.min(l,Math.max(4,n)))}px`,e.style.top=`${Math.round(p)}px`}hide(e){if(!this.open)return;let t=this.panel;if(t?.hasAttribute("popover"))try{t.hidePopover?.()}catch{}this.closed(),e&&this.renderRoot.querySelector(this.split?".caret":".main")?.focus()}closed(){for(let e of this.items())e instanceof f&&e.hide(!1);this.outside&&this.ownerDocument.removeEventListener("pointerdown",this.outside,!0),this.outside=void 0,this.open=!1}onMain(){i(this.disabled)||this.split&&i(this.mainDisabled)||(this.command?this.fire("office-command",{command:this.command}):this.toggle())}onTriggerKey(e){(e.key==="ArrowDown"||i(this.submenu)&&e.key==="ArrowRight")&&!i(this.disabled)&&(e.preventDefault(),e.stopPropagation(),this.show(0))}onMenuKey(e){let t=this.items(),o=t.findIndex(s=>s===e.target||s.contains(e.target)),r=s=>{e.preventDefault(),e.stopPropagation(),t[(s+t.length)%t.length]?.focus()};e.key==="ArrowDown"?r(o+1):e.key==="ArrowUp"?r(o-1):e.key==="Home"?r(0):e.key==="End"?r(t.length-1):e.key==="Escape"||i(this.submenu)&&e.key==="ArrowLeft"?(e.preventDefault(),e.stopPropagation(),this.hide(!0)):e.key==="Tab"&&this.hide(!1)}willUpdate(){i(this.disabled)&&this.hide(!1)}render(){let{label:e,split:t,open:o}=this,r=i(this.iconOnly),s=i(this.disabled),n=this.getAttribute("title")??e,l=this.nativePopover;return h`
			<div class="wrap ${s?"disabled":""}">
				<button
					class="main"
					part="button"
					type="button"
					title=${n}
					aria-label=${a(r?e:void 0)}
					aria-keyshortcuts=${a(this.keyshortcuts||void 0)}
					aria-haspopup=${a(t?void 0:"menu")}
					role=${a(i(this.submenu)?"menuitem":void 0)}
					tabindex=${i(this.submenu)?-1:0}
					aria-expanded=${a(t?void 0:String(o))}
					?disabled=${s||t&&i(this.mainDisabled)}
					@click=${this.onMain}
					@keydown=${this.onTriggerKey}
					@pointerenter=${()=>i(this.submenu)&&this.show(-1)}
					>${u(this.icon)}<span class="text" ?hidden=${r}>${e}</span></button
				>
				<!-- Without a split command the caret is decoration on one control, not a second button. -->
				<button
					class="caret"
					part="caret"
					type="button"
					title=${t?`${e} options`:n}
					aria-label=${a(t?`${e} options`:void 0)}
					aria-hidden=${a(t?void 0:"true")}
					aria-haspopup="menu"
					aria-expanded=${String(o)}
					tabindex=${t?0:-1}
					?disabled=${s}
					@click=${()=>!s&&this.toggle()}
					@keydown=${this.onTriggerKey}
					>${u(i(this.submenu)?"chevronRight":"chevronDown","chevron")}</button
				>
			</div>
			<div
				class="panel"
				role="menu"
				popover=${a(l?"auto":void 0)}
				?hidden=${!l&&!o}
				@toggle=${p=>p.newState==="closed"&&this.closed()}
				@keydown=${this.onMenuKey}
			>
				<slot></slot>
			</div>
		`}},O=b("office-ui-menu-button",()=>w);export{D as a,O as b};
